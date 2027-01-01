import { attachedJson, issueCredentialMessage, type DidCommPlaintext } from './didcomm-protocols.js';
import { proofsOf } from '@didcid/common/utils';
import { isPrivateHostname, fetchPublicHttps } from '@didcid/common/net';
import { CashuWallet, hasCashuState } from './cashu.js';
import { Polls } from './polls.js';
import { DidComm } from './didcomm.js';
import { Lightning, hasLightningKeys } from './lightning.js';
import { Addresses } from './addresses.js';
import { Grants } from './grants.js';
import { Memeplex } from './memeplex.js';
import { Groups } from './groups.js';
import { Nostr } from './nostr.js';
import {
    BACKUP_FIELD,
    BACKUP_LIMIT,
    backupIn,
    backupOperationSize,
    idForBackup,
    largestIdField,
    largestWalletField,
    forEachControllerPage,
    readControllerIndex,
    rebuildOwned,
    walletForBackup,
    type OwnedTarget,
} from './backups.js';
import type { CashuHost } from './cashu.js';
import { compareDids, listOwnedAssets, ownedEntryKey, ownedKeys, ownedPrefix, sealOwned, type OwnedKeys } from './owned.js';
import { imageSize } from 'image-size';
import { fileTypeFromBuffer } from 'file-type';
import { base64url } from 'multiformats/bases/base64';
import { ed25519PublicKeyToMultikey, multikeyToEd25519PublicKey, multibaseToBytes, bytesToMultibase } from '@didcid/cipher/multikey';
import type { Ed25519JwkPair } from '@didcid/cipher/types';
import { CID } from 'multiformats/cid';
import {
    ArchonError,
    InvalidDIDError,
    InvalidParameterError,
    KeymasterError,
    UnknownIDError,
    LightningStateError,
    CashuStateError,
    WalletNotFoundError,
} from '@didcid/common/errors';
import {
    GatekeeperInterface,
    DidCidDocument,
    DocumentMetadata,
    ResolveDIDOptions,
    Operation,
    OperationProof,
    ArchonEcdsaOperationProof,
    ProofPurpose,
} from '@didcid/clients/gatekeeper-types';
import {
    Challenge,
    ChallengeResponse,
    AddressInfo,
    AddressCheckResult,
    ResolvedAddressInfo,
    CheckWalletResult,
    AssetRevocation,
    CheckDIDResult,
    RepairDIDResult,
    CreateAssetOptions,
    CreateGrantOptions,
    GrantChanges,
    GrantInfo,
    MemeplexContinueOptions,
    MemeplexEditOptions,
    MemeplexHandOverOptions,
    MemeplexWithdrawOptions,
    MemeplexGrantRequest,
    MemeplexGrantRequestOptions,
    MemeplexObjectFields,
    MemeplexPublication,
    MemeplexPublishOptions,
    EncryptedMessage,
    FileAssetOptions,
    CreateResponseOptions,
    VerifyResponseOptions,
    DmailItem,
    DmailMessage,
    EncryptOptions,
    FileAsset,
    FixWalletResult,
    Group,
    Vault,
    VaultOptions,
    DidCommReceivedMessage,
    DidCommUnpackResult,
    IDInfo,
    ImageAsset,
    ImageFileAsset,
    IssueCredentialsOptions,
    IdentityOptions,
    ListDmailOptions,
    BindCredentialOptions,
    KeymasterInterface,
    KeymasterOptions,
    NodeCapabilities,
    LightningConfig,
    LightningBalance,
    LightningInvoice,
    LightningPayment,
    LightningPaymentRecord,
    LightningPaymentStatus,
    DecodedLightningInvoice,
    NostrKeys,
    NostrEvent,
    NoticeMessage,
    PollConfig,
    PossiblyProofed,
    CredentialProof,
    DataIntegrityProof,
    ViewBallotResult,
    StoredWallet,
    VerifiableCredential,
    ViewPollResult,
    WalletBase,
    WalletFile,
    WalletEncFile,
    Seed,
    CashuPayRequestOptions,
    CashuSendToOptions,
} from '@didcid/keymaster/types';
import {
    isWalletEncFile,
    isWalletFile
} from './db/typeGuards.js';
import {
    Cipher,
    EcdsaJwkPair,
    EcdsaJwkPrivate,
    EcdsaJwkPublic,
    OkpJwkPair,
} from '@didcid/cipher/types';
import {
    type DidCommEnc,
} from '@didcid/cipher/didcomm';
import { decryptWithPassphrase, encryptWithPassphrase } from '@didcid/cipher/passphrase';

// Wallet IDs and aliases are plain objects keyed by user-chosen names, so a
// name such as `constructor` or `__proto__` must be looked up and stored as an
// own property: `in` and indexing also see Object.prototype, and assigning
// `__proto__` replaces the prototype instead of adding an entry.
// Whether fixWallet removes an identity whose DID is in this state. One that
// holds Cashu state or Lightning keys is kept, because its funds do not depend
// on the DID resolving.
function fixRemovesId(id: IDInfo, state: string): boolean {
    return state === 'deactivated' && !hasCashuState(id) && !hasLightningKeys(id);
}

function hasName(map: object | undefined, name: string): boolean {
    return !!map && Object.prototype.hasOwnProperty.call(map, name);
}

function setName<T>(map: Record<string, T>, name: string, value: T): void {
    Object.defineProperty(map, name, { value, writable: true, enumerable: true, configurable: true });
}

function hexToBase64url(hex: string): string {
    const bytes = Buffer.from(hex, 'hex');
    return base64url.baseEncode(bytes);
}

function base64urlToHex(b64: string): string {
    const bytes = base64url.baseDecode(b64);
    return Buffer.from(bytes).toString('hex');
}

function isValidDID(did: string): boolean {
    if (typeof did !== 'string' || !did.startsWith('did:')) {
        return false;
    }

    const parts = did.split(':');
    if (parts.length < 3) {
        return false;
    }

    const suffix = parts.pop();
    if (!suffix) {
        return false;
    }

    try {
        CID.parse(suffix);
        return true;
    }
    catch {
        return false;
    }
}

const REMOTE_NAME_LOOKUP_TIMEOUT_MS = 2000;

// How many key indexes past an identity's stored one the wallet derives when
// looking for the key its document names. Each rotation advances the index by
// one, so this covers a backup made up to that many rotations ago.
const KEY_SEARCH_AHEAD = 100;

// The indexes at which an identity's keys are looked for: its stored index and
// the ones before it, then those after it up to `last`.
function keyIndexes(stored: number, last = stored): number[] {
    const indexes: number[] = [];
    for (let index = stored; index >= 0; index--) {
        indexes.push(index);
    }
    for (let index = stored + 1; index <= last; index++) {
        indexes.push(index);
    }
    return indexes;
}

type HDKeyLike = { derive(path: string): { privateKey?: Uint8Array | null } };
// Registries with no chain to anchor an operation: what a node accepts on one
// of them is in effect at once.
const UNANCHORED_REGISTRIES = ['local', 'hyperswarm', 'pin'];

// Whether a credential satisfies one challenge request: the request's schema
// and, when the request names issuers, one of them. Holders choosing what to
// present and verifiers checking it apply the same rule.
function meetsRequest(credential: VerifiableCredential, request: { schema: string, issuers?: string[] }): boolean {
    return !!request.schema && credential.credentialSchema?.id === request.schema &&
        (!request.issuers?.length || request.issuers.includes(credential.issuer));
}

// Assigns distinct candidates to requests, maximizing how many are met:
// accepts[r] lists the candidates request r accepts, and the result gives each
// request's candidate or -1. First-fit choice can spend a credential on a
// request another could have met; augmenting paths reassign it. Challenges
// are small, so the simple algorithm is enough.
function assignRequests(accepts: number[][]): number[] {
    const holder = new Map<number, number>();
    const claim = (request: number, seen: Set<number>): boolean => {
        for (const candidate of accepts[request]) {
            if (seen.has(candidate)) {
                continue;
            }
            seen.add(candidate);
            const current = holder.get(candidate);
            if (current === undefined || claim(current, seen)) {
                holder.set(candidate, request);
                return true;
            }
        }
        return false;
    };

    accepts.forEach((_, request) => claim(request, new Set()));

    const assigned = accepts.map(() => -1);
    for (const [candidate, request] of holder) {
        assigned[request] = candidate;
    }
    return assigned;
}

function isRemoteNameReference(value: string): boolean {
    if (typeof value !== 'string') {
        return false;
    }

    if (value.startsWith('did:') || value.startsWith('mailto:') || value.includes('://')) {
        return false;
    }

    if (/[/?#]/.test(value)) {
        return false;
    }

    const parts = value.split('@');
    return parts.length === 2 && !!parts[0] && !!parts[1];
}

const DefaultSchema = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "type": "object",
    "properties": {
        "propertyName": {
            "type": "string"
        }
    },
    "required": [
        "propertyName"
    ]
};

export enum DmailTags {
    DMAIL = 'dmail',
    INBOX = 'inbox',
    DRAFT = 'draft',
    SENT = 'sent',
    ARCHIVED = 'archived',
    DELETED = 'deleted',
    UNREAD = 'unread',
}

export enum NoticeTags {
    DMAIL = 'dmail',
    BALLOT = "ballot",
    POLL = "poll",
    CREDENTIAL = "credential",
}

// Data Integrity verification methods are Multikeys, whose term this context
// defines.
const MULTIKEY_CONTEXT = 'https://w3id.org/security/multikey/v1';

// No registered Data Integrity cryptosuite covers secp256k1 -- vc-di-ecdsa
// defines P-256 and P-384 only -- so the secp256k1 credential proof names a
// suite Archon defines rather than claiming one it does not implement. The
// bytes are unchanged: JCS canonicalization, sha256, base64url signature.
const ARCHON_SECP256K1_CRYPTOSUITE = 'archon-ecdsa-secp256k1-jcs-2026';

// What the first half of an owned rebuild returns: the identities to finish,
// and the restored lists to write to the owned store once the wallet is saved.
interface OwnedStart {
    targets: OwnedTarget[];
    entries: { identity: string, add: string[] }[];
    // Whether the store held every list before the restore.
    wasComplete: boolean;
}


// A dmail's sender is whoever created its asset: the controller of its first
// version. Its current controller is not, because an asset's owner can
// transfer it to any identity without that identity's consent. Gatekeeper
// accepts each update only when the previous version's controller signs it, so
// when every version has the creator as its controller, the creator wrote every
// version. A dmail whose controller has ever been anyone else is from no one.
function senderOf(versions: DidCidDocument[]): string | undefined {
    const creator = versions[0]?.didDocument?.controller;

    if (typeof creator !== 'string' || creator === '') {
        return undefined;
    }

    return versions.every(version => version.didDocument?.controller === creator) ? creator : undefined;
}

export default class Keymaster implements KeymasterInterface {
    private passphrase: string;
    private gatekeeper: GatekeeperInterface;
    // For an identity whose document names a key past its stored index (a
    // wallet restored from a backup older than its latest rotation), the
    // index of that key, once findKey has found it. Decryption looks that
    // far and no further, so a message the identity cannot decrypt costs no
    // more than before.
    private readonly keysAhead = new Map<string, number>();
    private db: WalletBase;
    private cipher: Cipher;
    private readonly defaultRegistry: string;
    private readonly ephemeralRegistry: string;
    private readonly maxAliasLength: number;
    private readonly maxDataLength: number;
    private readonly cashu: CashuWallet;
    private readonly polls: Polls;
    private readonly didcomm: DidComm;
    private readonly lightning: Lightning;
    private readonly addresses: Addresses;
    private readonly grants: Grants;
    private readonly memeplex: Memeplex;
    private readonly groups: Groups;
    private readonly nostr: Nostr;
    private _mutations: Promise<unknown> = Promise.resolve();
    // Node capability manifest (`<nodeURL>/api/v1/capabilities`), memoized once a
    // read settles it. `undefined` = not yet settled; `null` = node has no manifest
    // (older node / not a gateway) → callers proceed lazily rather than regress.
    // A failed read (timeout, network error, other non-2xx) is not memoized.
    private _nodeCapabilities?: NodeCapabilities | null;
    private _walletCache?: WalletFile;
    // An HD key together with the identity of the wallet whose seed it came
    // from. One value, so a key can never be observed under another wallet's
    // identity: encrypting a *different* wallet finds the identity does not
    // match and re-derives, rather than reusing a stale key.
    private _hdkeyCache?: { hdkey: any, seed: Uint8Array, id: string | undefined };
    // The owned-store keys of the seed they were derived from, and the asset
    // of each entry opened under them.
    private _ownedKeys?: { seed: Uint8Array, keys: OwnedKeys, opened: Map<string, string> };
    // A rebuild of an incomplete owned store, while one runs.
    private _ownedRebuild?: Promise<void>;
    // Why the last migration of owned lists into the store failed, if it did.
    private _ownedMigrationError?: string;

    constructor(options: KeymasterOptions) {
        if (!options || !options.gatekeeper || !options.gatekeeper.createDID) {
            throw new InvalidParameterError('options.gatekeeper');
        }
        if (!options.wallet || !options.wallet.loadWallet || !options.wallet.saveWallet) {
            throw new InvalidParameterError('options.wallet');
        }
        if (!options.cipher || !options.cipher.verifySig) {
            throw new InvalidParameterError('options.cipher');
        }
        if (!options.passphrase) {
            throw new InvalidParameterError('options.passphrase');
        }

        this.passphrase = options.passphrase;
        this.gatekeeper = options.gatekeeper;
        this.db = options.wallet;
        this.cipher = options.cipher;

        this.defaultRegistry = options.defaultRegistry || 'hyperswarm';
        // Ephemeral assets stay off-chain; `createAsset` downgrades them to `local` when the
        // controlling agent is local.
        this.ephemeralRegistry = 'hyperswarm';
        this.maxAliasLength = options.maxAliasLength || 32;
        this.maxDataLength = 8 * 1024; // 8 KB max data to store in a JSON object
        this.cashu = new CashuWallet({
            gatekeeper: this.gatekeeper as unknown as CashuHost['gatekeeper'],
            mutateWallet: mutator => this.mutateWallet(mutator),
            loadWallet: () => this.loadStoredWallet(),
            fetchIdInfo: (name, wallet) => this.fetchIdInfo(name, wallet),
            getSeed: wallet => this.getSeedFromCacheOrMnemonic(wallet),
            getCapabilities: async () => (await this.getNodeCapabilities()) as Record<string, unknown> | null,
            resolveDID: (did, options) => this.resolveDID(did, options),
            updateDID: (did, doc) => this.updateDID(did, doc),
            ownPublicKey: async (name) => {
                const keypair = await this.fetchKeyPair(name);
                if (!keypair) {
                    throw new KeymasterError('unable to resolve signing key');
                }
                return this.compressedKeyHex(keypair.publicJwk);
            },
            documentPublicKey: doc => this.compressedKeyHex(this.getPublicKeyJwk(doc)),
            findPrivateKey: (publicKeys, name) => this.findPrivateKey(publicKeys, name),
            requireDidCommRoute: (recipient, name) => this.didcomm.requireDidCommRoute(recipient, name),
            sendDidComm: (message, to, options) => this.sendDidComm(message, to, options),
            receiveDidComm: options => this.receiveDidComm(options),
            ackDidComm: (ids, options) => this.ackDidComm(ids, options),
        });
        this.polls = new Polls(this, {
            ephemeralRegistry: this.ephemeralRegistry,
            maxAliasLength: this.maxAliasLength,
            decryptVault: vault => this.decryptVault(vault),
            generateSaltedId: (vault, memberDID) => this.generateSaltedId(vault, memberDID),
            decryptResolvedJSON: (doc, identity) => this.decryptResolvedJSON(doc, identity),
            resolveVersions: dids => this.gatekeeper.resolveVersions(dids),
        });
        this.didcomm = new DidComm(this, {
            loadStoredWallet: () => this.loadStoredWallet(),
            gatekeeper: this.gatekeeper,
            cipher: this.cipher,
            getSeedFromCacheOrMnemonic: wallet => this.getSeedFromCacheOrMnemonic(wallet),
            absoluteKeyId: (ref, did) => this.absoluteKeyId(ref, did),
            findVerificationMethod: (doc, kid) => this.findVerificationMethod(doc, kid),
            requireNodeCapability: (capability, humanName) => this.requireNodeCapability(capability, humanName),
        });
        this.lightning = new Lightning(this, {
            loadStoredWallet: () => this.loadStoredWallet(),
            gatekeeper: this.gatekeeper,
            mutateWallet: mutator => this.mutateWallet(mutator),
            requireNodeCapability: (capability, humanName) => this.requireNodeCapability(capability, humanName),
        });
        this.addresses = new Addresses(this, {
            loadStoredWallet: () => this.loadStoredWallet(),
            mutateWallet: mutator => this.mutateWallet(mutator),
            isValidDID,
        });
        this.grants = new Grants(this, {
            updateFromDocument: (did, doc, current) => this.updateFromDocument(did, doc, current),
        });
        this.memeplex = new Memeplex(this, {
            gatekeeper: this.gatekeeper,
        });
        this.groups = new Groups(this);
        this.nostr = new Nostr(this, {
            loadStoredWallet: () => this.loadStoredWallet(),
            cipher: this.cipher,
            mutateWallet: mutator => this.mutateWallet(mutator),
            deriveNostrKeyPair: account => this.deriveNostrKeyPair(account),
        });
    }

    async listRegistries(): Promise<string[]> {
        return this.gatekeeper.listRegistries();
    }

    // Whatever replaces the wallet takes its turn here, so nothing can change the
    // passphrase or the wallet under a mutation working on its own copy. A mutator
    // must not call anything that queues, which would wait on itself.
    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const queued = this._mutations.then(work, work);
        this._mutations = queued.catch(() => {});
        return queued;
    }

    // On a copy, published only once it is saved: a mutator that throws or a write
    // that fails leaves the wallet as it was. Cashu depends on this, since a journal
    // record visible in the cache but not on disk could be submitted and then lost.
    private mutateWallet(
        mutator: (wallet: WalletFile) => void | Promise<void>
    ): Promise<void> {
        return this.enqueue(() => this.mutateInTurn(mutator));
    }

    // mutateWallet for work that already holds its turn in the queue.
    private async mutateInTurn(
        mutator: (wallet: WalletFile) => void | Promise<void>
    ): Promise<void> {
        // Refuses if there is no wallet to load.
        await this.loadStoredWalletInTurn();

        let saved: WalletFile | undefined;

        await this.db.updateWallet(async (stored: StoredWallet) => {
            const before = JSON.stringify(this._walletCache);
            const decrypted: WalletFile = JSON.parse(before);

            await mutator(decrypted);
            const after = JSON.stringify(decrypted);

            if (before === after) {
                return;
            }

            const reenc = await this.encryptWalletForStorage(decrypted);
            Object.assign(stored as WalletEncFile, reenc);
            saved = decrypted;
        });

        if (saved) {
            this._walletCache = saved;
        }
    }

    /**
     * The wallet as it is handed out: version 2, with every identity's `owned`
     * list. A wallet whose lists are in the owned store (version 3) gets them
     * read from it, so this reads the whole store; everything inside the
     * Keymaster uses the stored form instead.
     */
    async loadWallet(): Promise<WalletFile> {
        const wallet = await this.loadStoredWallet();
        if (wallet.version !== 3) {
            return wallet;
        }
        return this.walletWithOwned(wallet);
    }

    // A copy of a version 3 wallet as version 2, with each identity's list from
    // the store. While the store is incomplete, or holds another seed's entries
    // because the wallet is being replaced, the lists may be missing assets, so
    // every identity is listed in the copy's `ownedIncomplete`: a wallet saved
    // from it is then not taken to hold complete lists.
    private async walletWithOwned(wallet: WalletFile): Promise<WalletFile> {
        const store = this.db.owned;
        if (wallet.version !== 3 || !store) {
            return wallet;
        }

        const keys = await this.ownedKeysFor(wallet);
        const copy: WalletFile = JSON.parse(JSON.stringify(wallet));
        copy.version = 2;
        for (const id of Object.values(copy.ids)) {
            const owned = await this.listOwned(wallet, id.did);
            if (owned.length > 0) {
                id.owned = owned;
            }
        }

        const state = await store.getOwnedState();
        if (!state?.complete || state.fingerprint !== keys.fingerprint) {
            const incomplete = new Set([...(copy.ownedIncomplete ?? []), ...Object.values(copy.ids).map(id => id.did)]);
            if (incomplete.size > 0) {
                copy.ownedIncomplete = Array.from(incomplete);
            }
        }
        return copy;
    }

    // The wallet as the Keymaster keeps it. When it has to be read from the
    // backend, that takes a turn in the queue, because loading may migrate
    // the owned lists or empty a store of another seed.
    private async loadStoredWallet(): Promise<WalletFile> {
        if (this._walletCache) {
            return this._walletCache;
        }
        return this.enqueue(() => this.loadStoredWalletInTurn());
    }

    // loadStoredWallet for work that already holds its turn.
    private async loadStoredWalletInTurn(): Promise<WalletFile> {
        if (this._walletCache) {
            return this._walletCache;
        }

        const stored = await this.db.loadWallet() as WalletFile | null;

        if (!stored) {
            // Reading never creates. An empty store here is an unmounted
            // volume, a wiped database or a switched backend as often as it is
            // a first run, and the two cannot be told apart from the store.
            // Callers that provision say so through loadOrCreateWallet (#1037).
            throw new WalletNotFoundError();
        }

        const decrypted = await this.decryptWallet(stored);
        const upgraded = await this.upgradeWallet(decrypted);
        this._walletCache = await this.settleOwned(upgraded);
        return this._walletCache;
    }

    private async ownedKeysFor(wallet: WalletFile): Promise<OwnedKeys> {
        const seed = await this.getSeedFromCacheOrMnemonic(wallet);
        if (this._ownedKeys?.seed !== seed) {
            const keys = ownedKeys(seed);
            const opened = this._ownedKeys?.keys.fingerprint === keys.fingerprint ? this._ownedKeys.opened : new Map<string, string>();
            this._ownedKeys = { seed, keys, opened };
        }
        return this._ownedKeys.keys;
    }

    private async listOwned(wallet: WalletFile, identity: string): Promise<string[]> {
        const keys = await this.ownedKeysFor(wallet);
        return listOwnedAssets(this.db.owned!, keys, identity, this._ownedKeys!.opened);
    }

    // Pairs a wallet just loaded or saved with the owned store, in the turn
    // that loaded or saved it, and returns the wallet to keep in memory.
    //
    // A version 2 wallet's lists are moved into the store. A version 3 wallet
    // whose store has another seed's fingerprint, or none, gets the store
    // emptied and marked incomplete, and a rebuild from the controller index.
    // Either way, entries under an identity the wallet does not have are removed.
    private async settleOwned(wallet: WalletFile): Promise<WalletFile> {
        const store = this.db.owned;

        if (!store) {
            if (wallet.version === 3) {
                // Only a backend with a store can hold the lists elsewhere.
                // The lists of such a wallet are not here, so fixWallet is
                // asked to rebuild every one.
                wallet.version = 2;
                const incomplete = new Set([...(wallet.ownedIncomplete ?? []), ...Object.values(wallet.ids).map(id => id.did)]);
                if (incomplete.size > 0) {
                    wallet.ownedIncomplete = Array.from(incomplete);
                }
            }
            return wallet;
        }

        const keys = await this.ownedKeysFor(wallet);

        if (wallet.version !== 3) {
            return this.migrateOwned(wallet, keys);
        }

        let state = await store.getOwnedState();
        if (state?.fingerprint !== keys.fingerprint) {
            state = { fingerprint: keys.fingerprint, complete: false };
            await store.clearOwned(state);
        }
        await this.dropStrayOwned(wallet, keys);
        if (!state.complete) {
            this.scheduleOwnedRebuild();
        }
        return wallet;
    }

    // Moves a version 2 wallet's lists into the store: every entry is written,
    // the store is marked complete, and only then is the wallet saved without
    // its lists, as version 3. A migration that fails leaves the version 2
    // wallet in place, and the next load tries again; entries already written
    // are found there and not written twice.
    private async migrateOwned(wallet: WalletFile, keys: OwnedKeys): Promise<WalletFile> {
        const store = this.db.owned!;

        try {
            const state = await store.getOwnedState();
            const sameSeed = state?.fingerprint === keys.fingerprint;

            if (sameSeed) {
                // Merged into the store: entries of identities the wallet does
                // not have are removed, and the lists of those it has are added.
                await this.dropStrayOwned(wallet, keys);
            }
            else {
                await store.clearOwned({ fingerprint: keys.fingerprint, complete: false });
            }

            for (const id of Object.values(wallet.ids)) {
                if (id.owned && id.owned.length > 0) {
                    await store.addOwned(id.owned.map(did => sealOwned(keys, id.did, did)));
                }
            }

            // A store that already held this seed's entries holds every list
            // only if the wallet's own lists are complete.
            const complete = !sameSeed || !(wallet.ownedIncomplete?.length) || !!state?.complete;
            await store.setOwnedState({ fingerprint: keys.fingerprint, complete });

            const migrated: WalletFile = JSON.parse(JSON.stringify(wallet));
            migrated.version = 3;
            for (const id of Object.values(migrated.ids)) {
                delete id.owned;
            }

            const ok = await this.db.saveWallet(await this.encryptWalletForStorage(migrated), true);
            if (!ok) {
                throw new KeymasterError('save wallet failed');
            }

            this._ownedMigrationError = undefined;
            if (!complete) {
                this.scheduleOwnedRebuild();
            }
            return migrated;
        }
        catch (error: any) {
            this._ownedMigrationError = String(error?.message ?? error);
            console.error(`Owned assets were not moved out of the wallet, which keeps its lists for now: ${this._ownedMigrationError}`);
            return wallet;
        }
    }

    // Removes the entries under every prefix that names none of the wallet's
    // identities: those of identities the wallet no longer has.
    private async dropStrayOwned(wallet: WalletFile, keys: OwnedKeys): Promise<void> {
        const store = this.db.owned!;
        const known = new Set(Object.values(wallet.ids).map(id => ownedPrefix(keys, id.did)));
        for (const prefix of await store.listOwnedPrefixes()) {
            if (!known.has(prefix)) {
                await store.removeOwnedPrefix(prefix);
            }
        }
    }

    // Starts a rebuild of an incomplete store after the current turn, unless
    // one is running. It is tried once; fixWallet tries again.
    private scheduleOwnedRebuild(): void {
        if (this._ownedRebuild) {
            return;
        }
        this._ownedRebuild = (async () => {
            await Promise.resolve();
            try {
                await this.rebuildOwnedStore();
            }
            catch {
                // The store stays incomplete, which checkWallet reports.
            }
            finally {
                this._ownedRebuild = undefined;
            }
        })();
    }

    // Adds every asset the controller index lists for each identity, one page
    // per turn in the queue, and marks the store complete once every page of
    // every identity has been read. Nothing is removed.
    private async rebuildOwnedStore(): Promise<boolean> {
        const wallet = await this.loadStoredWallet();
        if (wallet.version !== 3 || !this.db.owned) {
            return false;
        }

        const { fingerprint } = await this.ownedKeysFor(wallet);
        const scanned = Object.values(wallet.ids).map(id => id.did);
        let complete = true;
        const written: boolean[] = [];

        for (const identity of scanned) {
            try {
                await forEachControllerPage(this.gatekeeper, identity, async (assets) => {
                    written.push(await this.enqueue(() => this.addIndexedAssets(identity, assets, fingerprint)));
                });
            }
            catch {
                complete = false;
            }
        }
        // A page that could not be written leaves the store incomplete.
        if (written.includes(false)) {
            complete = false;
        }

        if (complete) {
            complete = await this.enqueue(() => this.markOwnedComplete(fingerprint, new Set(scanned)));
        }
        return complete;
    }

    // Adds a page of the controller index to an identity's entries, leaving
    // out assets whose deletion waits to be anchored. Nothing is written if
    // the wallet was replaced meanwhile. Returns whether the page was written.
    private async addIndexedAssets(identity: string, assets: string[], fingerprint: string): Promise<boolean> {
        const wallet = await this.loadStoredWalletInTurn();
        const store = this.db.owned;
        if (wallet.version !== 3 || !store) {
            return false;
        }
        const keys = await this.ownedKeysFor(wallet);
        const id = Object.values(wallet.ids).find(info => info.did === identity);
        if (keys.fingerprint !== fingerprint || !id) {
            return false;
        }
        const revoking = new Set(id.revoking ?? []);
        await store.addOwned(assets.filter(did => !revoking.has(did)).map(did => sealOwned(keys, identity, did)));
        return true;
    }

    // Marks the store complete, unless the wallet was replaced or has an
    // identity added since the rebuild read the identities it scanned: that
    // identity's index was not read, so fixWallet or the next load does it.
    private async markOwnedComplete(fingerprint: string, scanned: Set<string>): Promise<boolean> {
        const wallet = await this.loadStoredWalletInTurn();
        const store = this.db.owned;
        if (wallet.version !== 3 || !store) {
            return false;
        }
        if (Object.values(wallet.ids).some(id => !scanned.has(id.did))) {
            return false;
        }
        const keys = await this.ownedKeysFor(wallet);
        const state = await store.getOwnedState();
        if (keys.fingerprint === fingerprint && state?.fingerprint === fingerprint) {
            await store.setOwnedState({ fingerprint, complete: true });
            return true;
        }
        return false;
    }

    // Whether the wallet's lists are in a store that does not hold all of them.
    private async ownedStoreIncomplete(wallet: WalletFile): Promise<boolean> {
        const store = this.db.owned;
        if (wallet.version !== 3 || !store) {
            return false;
        }
        const keys = await this.ownedKeysFor(wallet);
        const state = await store.getOwnedState();
        return !state?.complete || state.fingerprint !== keys.fingerprint;
    }

    // The assets an identity owns, sorted by DID: from the store for a version
    // 3 wallet, from the identity's list otherwise.
    private async ownedAssets(wallet: WalletFile, id: IDInfo): Promise<string[]> {
        const store = this.db.owned;
        if (wallet.version === 3 && store) {
            return this.listOwned(wallet, id.did);
        }
        return Array.from(new Set(id.owned ?? [])).sort(compareDids);
    }

    // Writes changes to identities' entries. For a version 2 wallet the
    // store holds only what a failed migration wrote, and only removals are
    // written to it, so a removed asset is not written back from the store.
    private async changeOwnedEntries(wallet: WalletFile, changes: { identity: string, add?: string[], remove?: string[] }[]): Promise<void> {
        const store = this.db.owned;
        if (!store) {
            return;
        }
        const keys = await this.ownedKeysFor(wallet);
        for (const { identity, add = [], remove = [] } of changes) {
            if (remove.length > 0) {
                await store.removeOwned(ownedPrefix(keys, identity), remove.map(did => ownedEntryKey(keys, identity, did)));
            }
            if (add.length > 0 && wallet.version === 3) {
                await store.addOwned(add.map(did => sealOwned(keys, identity, did)));
            }
        }
    }

    /**
     * Load the wallet, creating one only when the store holds none.
     *
     * The one call that provisions. Callers that mean to -- first-run startup,
     * `create-wallet` -- name it, so creation is a decision at a call site
     * rather than a side effect of a read.
     *
     * Goes through `loadWallet` so the cache is honoured: an instance that has
     * already loaded a wallet keeps it even if the store underneath has since
     * been emptied, which is the same lost-store case `loadWallet` refuses.
     */
    async loadOrCreateWallet(): Promise<WalletFile> {
        try {
            await this.loadStoredWallet();
        }
        catch (error) {
            if (!(error instanceof WalletNotFoundError)) {
                throw error;
            }
            await this.newWallet();
        }

        return this.loadWallet();
    }

    async saveWallet(
        wallet: StoredWallet,
        overwrite = true
    ): Promise<boolean> {
        return this.enqueue(() => this.storeWallet(wallet, overwrite));
    }

    private async storeWallet(
        wallet: StoredWallet,
        overwrite: boolean
    ): Promise<boolean> {
        // Decrypt if encrypted to verify passphrase and get decrypted form
        const decrypted = await this.decryptWallet(wallet);
        const upgraded: WalletFile = await this.upgradeWallet(decrypted);
        if (upgraded.version === 3 && !this.db.owned) {
            // Its owned lists are in the store of the backend it came from,
            // so saved here it would have none.
            throw new KeymasterError('A version 3 wallet keeps its owned assets in a store this backend does not have; export the wallet as version 2 and save that instead');
        }
        let toStore: WalletEncFile = await this.encryptWalletForStorage(upgraded);

        // The wallet is saved as it arrives, and only then paired with the
        // owned store, in this same turn: a failed save leaves the old wallet
        // and its store as they were.
        const ok = await this.db.saveWallet(toStore, overwrite);
        if (ok) {
            this._walletCache = undefined;
            this._walletCache = await this.settleOwned(upgraded);
        }
        return ok;
    }

    async newWallet(
        mnemonic?: string,
        overwrite = false
    ): Promise<WalletFile> {
        let phrase: string;
        let hdkey: any;

        try {
            phrase = mnemonic || this.cipher.generateMnemonic();
            hdkey = this.cipher.generateHDKey(phrase);
        } catch (error) {
            throw new InvalidParameterError('mnemonic');
        }

        // Encrypted in its turn, so the passphrase is the one current when it is saved.
        return this.enqueue(async () => {
            const mnemonicEnc = await encryptWithPassphrase(phrase, this.passphrase);
            const wallet: WalletFile = {
                version: 2,
                seed: { mnemonicEnc },
                counter: 0,
                ids: {}
            };
            // Warm for the save below, which would otherwise re-derive this key.
            this._hdkeyCache = { hdkey, seed: this.cipher.mnemonicToSeed(phrase), id: this.hdkeyCacheId(wallet.seed) };

            const ok = await this.storeWallet(wallet, overwrite);
            if (!ok) {
                throw new KeymasterError('save wallet failed');
            }

            return wallet;
        });
    }

    async decryptMnemonic(): Promise<string> {
        const wallet = await this.loadStoredWallet();
        return this.getMnemonicForDerivation(wallet);
    }

    async getMnemonicForDerivation(wallet: WalletFile): Promise<string> {
        return decryptWithPassphrase(wallet.seed.mnemonicEnc!, this.passphrase!);
    }

    async changePassphrase(newPassphrase: string): Promise<boolean> {
        if (!newPassphrase) {
            throw new InvalidParameterError('newPassphrase');
        }

        return this.enqueue(async () => {
            const wallet: WalletFile = JSON.parse(JSON.stringify(await this.loadStoredWalletInTurn()));
            const mnemonic = await decryptWithPassphrase(wallet.seed.mnemonicEnc!, this.passphrase);
            wallet.seed.mnemonicEnc = await encryptWithPassphrase(mnemonic, newPassphrase);

            // Rotation re-encrypts the same mnemonic, so the HD key is unchanged.
            // Derive it rather than adopt whatever the cache holds, so the new
            // identity cannot be attached to another wallet's key; the re-encrypt
            // below then reuses this entry instead of re-deriving.
            const hdkey = this.cipher.generateHDKey(mnemonic);
            this._hdkeyCache = { hdkey, seed: this.cipher.mnemonicToSeed(mnemonic), id: this.hdkeyCacheId(wallet.seed) };

            const encrypted = await this.encryptWalletForStorage(wallet);
            const ok = await this.db.saveWallet(encrypted, true);

            if (!ok) {
                throw new KeymasterError('Failed to save wallet with new passphrase');
            }

            // Only now, together: a failed save leaves the old passphrase working.
            this.passphrase = newPassphrase;
            this._walletCache = wallet;
            return true;
        });
    }

    // A wallet entry is removed only when its DID resolves as deactivated.
    // A DID that does not resolve may only be unknown to this node for now
    // (the Gatekeeper is down or has not synced), so it is reported and kept.
    private async walletDidState(did: string): Promise<'active' | 'deactivated' | 'unresolved'> {
        try {
            const doc = await this.resolveDID(did);

            if (doc.didResolutionMetadata?.error) {
                return 'unresolved';
            }

            return doc.didDocumentMetadata?.deactivated ? 'deactivated' : 'active';
        }
        catch {
            return 'unresolved';
        }
    }

    // The state of a DID in an identity's `owned` list. Besides the states of
    // walletDidState, `elsewhere` is an asset now controlled by another DID.
    private async ownedDidState(did: string, controller: string): Promise<'active' | 'deactivated' | 'unresolved' | 'elsewhere'> {
        let doc: DidCidDocument;
        try {
            doc = await this.resolveDID(did);
        }
        catch {
            return 'unresolved';
        }

        if (doc.didResolutionMetadata?.error) {
            return 'unresolved';
        }
        // An asset with validUntil is deleted when it expires, and a wallet
        // keeps neither in its owned list.
        if (doc.didDocumentMetadata?.deactivated || doc.didDocumentRegistration?.validUntil) {
            return 'deactivated';
        }
        if (doc.didDocument?.controller !== controller) {
            return 'elsewhere';
        }
        return 'active';
    }

    async checkWallet(): Promise<CheckWalletResult> {
        const wallet = await this.loadStoredWallet();

        let checked = 0;
        let unresolved = 0;
        let deleted = 0;
        let ownedElsewhere = 0;
        let ownedMissing = 0;
        const ownedUnchecked: string[] = [];

        const count = async (did: string) => {
            const state = await this.walletDidState(did);

            if (state === 'deactivated') {
                deleted += 1;
            }
            else if (state === 'unresolved') {
                unresolved += 1;
            }

            checked += 1;
            return state;
        };

        // Reading the wallet's keys fails for a key problem, which is raised.
        // Resolving the seed bank fails only because the Gatekeeper cannot
        // answer, so the seed bank is then counted as one unresolved DID.
        const keypair = await this.hdKeyPair();
        let seedBankDid: string | undefined;
        try {
            const seedBank = await this.resolveSeedBank();
            if (seedBank.didResolutionMetadata?.error) {
                throw new KeymasterError(seedBank.didResolutionMetadata.error);
            }
            seedBankDid = seedBank.didDocument?.id;
        }
        catch {
            unresolved += 1;
            checked += 1;
        }

        // Identities that fixWallet removes, which get no assets added.
        const removedIds = new Set<string>();
        for (const name of Object.keys(wallet.ids)) {
            if (fixRemovesId(wallet.ids[name], await count(wallet.ids[name].did))) {
                removedIds.add(wallet.ids[name].did);
            }
        }

        for (const id of Object.values(wallet.ids)) {
            const owned = await this.ownedAssets(wallet, id);

            // Assets the controller index lists that the identity's list lacks,
            // which fixWallet adds. One whose deletion waits to be anchored has
            // left the list but is still in the index.
            if (!removedIds.has(id.did)) {
                try {
                    const listed = new Set([...owned, ...(id.revoking ?? [])]);
                    for (const did of new Set(await readControllerIndex(this.gatekeeper, id.did))) {
                        if (!listed.has(did)) {
                            ownedMissing += 1;
                        }
                    }
                }
                catch {
                    ownedUnchecked.push(id.did);
                }
            }

            for (const did of owned) {
                const state = await this.ownedDidState(did, id.did);

                if (state === 'deactivated') {
                    deleted += 1;
                }
                else if (state === 'unresolved') {
                    unresolved += 1;
                }
                else if (state === 'elsewhere') {
                    ownedElsewhere += 1;
                }

                checked += 1;
            }

            for (const did of id.held ?? []) {
                await count(did);
            }
        }

        for (const did of Object.values(wallet.aliases ?? {})) {
            await count(did);
        }

        // A DID of the same length stands in for the seed bank's when it did not resolve.
        const controller = seedBankDid ?? wallet.ids[Object.keys(wallet.ids)[0]]?.did ?? 'did:cid:' + 'x'.repeat(59);
        const payload = this.cipher.encryptMessage(keypair.publicJwk, JSON.stringify(walletForBackup(wallet)));

        return {
            checked,
            unresolved,
            deleted,
            ownedElsewhere,
            ownedMissing,
            ownedUnchecked,
            ownedIncomplete: [...(wallet.ownedIncomplete ?? [])],
            ownedStoreIncomplete: await this.ownedStoreIncomplete(wallet),
            ...(this._ownedMigrationError !== undefined && { ownedMigrationError: this._ownedMigrationError }),
            backupSize: backupOperationSize(payload, controller, this.defaultRegistry),
            backupLimit: BACKUP_LIMIT,
        };
    }

    async fixWallet(): Promise<FixWalletResult> {
        let idsRemoved = 0;
        let ownedRemoved = 0;
        let heldRemoved = 0;
        let aliasesRemoved = 0;
        let idsUnresolved = 0;
        let ownedUnresolved = 0;
        let heldUnresolved = 0;
        let aliasesUnresolved = 0;
        let ownedElsewhere = 0;
        let ownedAdded = 0;
        const idsKept: string[] = [];
        const ownedIncomplete: string[] = [];

        await this.enqueue(async () => {
            const loaded = await this.loadStoredWalletInTurn();
            const inStore = loaded.version === 3 && !!this.db.owned;
            // Identities removed, whose entries go once the wallet is saved.
            const removedIds: string[] = [];
            // Entry changes, written after the wallet is saved.
            const changes: { identity: string, add: string[], remove: string[] }[] = [];
            let allRead = true;

            await this.mutateInTurn(async (wallet) => {

                for (const name of Object.keys(wallet.ids)) {
                    const state = await this.walletDidState(wallet.ids[name].did);

                    if (state === 'unresolved') {
                        idsUnresolved++;
                    }
                    else if (state === 'deactivated') {
                        if (!fixRemovesId(wallet.ids[name], state)) {
                            idsKept.push(name);
                            continue;
                        }
                        removedIds.push(wallet.ids[name].did);
                        delete wallet.ids[name];
                        idsRemoved++;
                    }
                }

                // DIDs of the identities whose controller index was read in full.
                const indexRead = new Set<string>();

                for (const id of Object.values(wallet.ids)) {
                    // Read once per identity per run. A failure is reported, and
                    // the next run tries again.
                    let indexed: string[] | undefined;
                    try {
                        indexed = await readControllerIndex(this.gatekeeper, id.did);
                        indexRead.add(id.did);
                    }
                    catch {
                        ownedIncomplete.push(id.did);
                        allRead = false;
                    }

                    const listed = inStore ? await this.ownedAssets(wallet, id) : (id.owned ?? []);
                    // Removed here, so not added back from the index.
                    const rejected = new Set<string>();
                    const kept: string[] = [];
                    for (const did of listed) {
                        const state = await this.ownedDidState(did, id.did);

                        if (state === 'deactivated') {
                            ownedRemoved++;
                            rejected.add(did);
                            continue;
                        }
                        if (state === 'elsewhere') {
                            ownedRemoved++;
                            ownedElsewhere++;
                            rejected.add(did);
                            continue;
                        }
                        if (state === 'unresolved') {
                            ownedUnresolved++;
                        }
                        kept.push(did);
                    }

                    const added: string[] = [];
                    if (indexed) {
                        // An asset whose deletion waits to be anchored is still
                        // listed by the index, but has already left `owned`.
                        const owned = new Set(kept);
                        const revoking = new Set(id.revoking ?? []);
                        for (const did of indexed) {
                            if (!owned.has(did) && !revoking.has(did) && !rejected.has(did)) {
                                owned.add(did);
                                added.push(did);
                                ownedAdded++;
                            }
                        }
                    }

                    if (inStore) {
                        changes.push({ identity: id.did, add: added, remove: Array.from(rejected) });
                    }
                    else {
                        // A removal also takes out any entry a failed migration
                        // wrote, before the wallet is saved without the DID.
                        await this.changeOwnedEntries(wallet, [{ identity: id.did, remove: Array.from(rejected) }]);
                        if (id.owned || added.length > 0) {
                            id.owned = [...kept, ...added];
                        }
                    }

                    if (id.held) {
                        const kept: string[] = [];
                        for (const did of id.held) {
                            const state = await this.walletDidState(did);

                            if (state === 'deactivated') {
                                heldRemoved++;
                                continue;
                            }
                            if (state === 'unresolved') {
                                heldUnresolved++;
                            }
                            kept.push(did);
                        }
                        id.held = kept;
                    }
                }

                if (wallet.aliases) {
                    for (const alias of Object.keys(wallet.aliases)) {
                        const state = await this.walletDidState(wallet.aliases[alias]);

                        if (state === 'deactivated') {
                            delete wallet.aliases[alias];
                            aliasesRemoved++;
                        }
                        else if (state === 'unresolved') {
                            aliasesUnresolved++;
                        }
                    }
                }

                if (wallet.ownedIncomplete) {
                    const dids = new Set(Object.values(wallet.ids).map(id => id.did));
                    const left = wallet.ownedIncomplete.filter(did => dids.has(did) && !indexRead.has(did));
                    if (left.length > 0) {
                        wallet.ownedIncomplete = left;
                    }
                    else {
                        delete wallet.ownedIncomplete;
                    }
                }
            });

            const store = this.db.owned;
            if (store) {
                const wallet = await this.loadStoredWalletInTurn();
                const keys = await this.ownedKeysFor(wallet);
                // Saved without these identities first, so a stop between the
                // two writes leaves entries that the next load removes.
                for (const did of removedIds) {
                    await store.removeOwnedPrefix(ownedPrefix(keys, did));
                }
                await this.changeOwnedEntries(wallet, changes);
                // Every identity's index was read and added, which is what a
                // rebuild of the store does.
                if (inStore && allRead) {
                    await store.setOwnedState({ fingerprint: keys.fingerprint, complete: true });
                }
            }
        });

        return {
            idsRemoved,
            ownedRemoved,
            heldRemoved,
            aliasesRemoved,
            idsUnresolved,
            ownedUnresolved,
            heldUnresolved,
            aliasesUnresolved,
            ownedElsewhere,
            ownedAdded,
            ...(idsKept.length > 0 && { idsKept }),
            ...(ownedIncomplete.length > 0 && { ownedIncomplete }),
        };
    }

    async resolveSeedBank(): Promise<DidCidDocument> {
        const keypair = await this.hdKeyPair();

        const operation: Operation = {
            type: "create",
            created: new Date(0).toISOString(),
            registration: {
                version: 1,
                type: "agent",
                registry: this.defaultRegistry,
            },
            publicJwk: keypair.publicJwk,
        };

        const msgHash = this.cipher.hashJSON(operation);
        // Deliberately not `operationProof`: this DID is the CID of the
        // operation, proof included, so signing it any other way computes a
        // different DID and orphans every wallet that already has one.
        const signatureHex = this.cipher.signHash(msgHash, keypair.privateJwk);
        const signed: Operation = {
            ...operation,
            proof: {
                type: "EcdsaSecp256k1Signature2019",
                created: new Date(0).toISOString(),
                verificationMethod: "#key-1",
                proofPurpose: "authentication",
                proofValue: hexToBase64url(signatureHex),
            }
        }
        const did = await this.gatekeeper.createDID(signed);
        return this.gatekeeper.resolveDID(did);
    }

    async updateSeedBank(doc: DidCidDocument): Promise<boolean> {
        const keypair = await this.hdKeyPair();
        const did = doc.didDocument?.id;
        if (!did) {
            throw new InvalidParameterError('seed bank missing DID');
        }
        const current = await this.gatekeeper.resolveDID(did);
        const previd = current.didDocumentMetadata?.versionId;

        const operation: Operation = {
            type: "update",
            did,
            previd,
            doc,
        };

        const signed: Operation = {
            ...operation,
            proof: this.operationProof(operation, { verificationMethod: `${did}#key-1`, keypair }),
        };

        return await this.gatekeeper.updateDID(signed);
    }

    async backupWallet(registry = this.defaultRegistry, wallet?: WalletFile): Promise<string> {

        if (!wallet) {
            wallet = await this.loadStoredWallet();
        }

        const keypair = await this.hdKeyPair();
        const seedBank = await this.resolveSeedBank();
        const controller = seedBank.didDocument?.id;
        // `owned` is left out of a copy; the wallet itself is not changed.
        const copy = walletForBackup(wallet);
        const backup = this.cipher.encryptMessage(keypair.publicJwk, JSON.stringify(copy));

        const operation: Operation = {
            type: "create",
            created: new Date().toISOString(),
            registration: {
                version: 1,
                type: "asset",
                registry: registry,
            },
            controller,
            data: { [BACKUP_FIELD]: backup },
        };

        const signed: Operation = {
            ...operation,
            proof: this.operationProof(operation, {
                verificationMethod: `${controller}#key-1`,
                keypair,
            }),
        };

        const size = JSON.stringify(signed).length;
        if (size > BACKUP_LIMIT) {
            throw new KeymasterError(`Wallet backup is ${size} bytes, over the ${BACKUP_LIMIT}-byte limit; its largest field is ${largestWalletField(copy)}`);
        }

        const backupDID = await this.gatekeeper.createDID(signed);

        if (seedBank.didDocumentData && typeof seedBank.didDocumentData === 'object' && !Array.isArray(seedBank.didDocumentData)) {
            const data = seedBank.didDocumentData as { wallet?: string };
            data.wallet = backupDID;
            await this.updateSeedBank(seedBank);
        }

        return backupDID;
    }

    // A failed recovery throws: on a new device the current wallet is empty,
    // and returning it would look like the recovery of a wallet with nothing in
    // it. The errors of reading the node are passed on as they are.
    async recoverWallet(did?: string): Promise<WalletFile> {
        let targets: OwnedTarget[];
        let wasComplete = false;

        if (!did) {
            const seedBank = await this.resolveSeedBank();
            if (seedBank.didDocumentData && typeof seedBank.didDocumentData === 'object' && !Array.isArray(seedBank.didDocumentData)) {
                const data = seedBank.didDocumentData as { wallet?: string };
                did = data.wallet;
            }
            if (!did) {
                throw new InvalidParameterError('no wallet backup found');
            }
        }

        const keypair = await this.hdKeyPair();
        const data = await this.resolveAsset(did);
        const found = data ? backupIn(data) : undefined;
        if (!found) {
            throw new InvalidParameterError('not a wallet backup');
        }

        let wallet: any;
        try {
            wallet = JSON.parse(this.cipher.decryptMessage(keypair.privateJwk, found.payload, keypair.publicJwk));
        }
        catch {
            throw new InvalidParameterError('wallet backup cannot be decrypted');
        }

        await this.enqueue(async () => {
            const before = await this.loadStoredWalletInTurn();
            const inStore = before.version === 3 && !!this.db.owned;
            let started: OwnedStart;

            await this.mutateInTurn(async (current) => {
                const previous: WalletFile = JSON.parse(JSON.stringify(current));

                if (isWalletFile(wallet)) {
                    const mnemonic = await this.decryptMnemonic();
                    // Backup might have a different mnemonic passphase so re-encrypt
                    wallet.seed.mnemonicEnc = await encryptWithPassphrase(mnemonic, this.passphrase);
                }

                // Clear all existing properties from the current wallet
                // This ensures a clean slate before restoring the recovered wallet
                for (const k in current) {
                    delete current[k as keyof StoredWallet];
                }

                // Decrypt the wallet if needed
                wallet = isWalletEncFile(wallet) ? await this.decryptWalletFromStorage(wallet) : wallet;

                // Upgrade the recovered wallet to the latest version if needed
                wallet = await this.upgradeWallet(wallet);

                // Copy all properties from the recovered wallet into the cleared current wallet
                // This effectively replaces the current wallet with the recovered one
                Object.assign(current, wallet);
                // The recovered wallet keeps its lists where the current one does.
                current.version = inStore ? 3 : 2;

                started = await this.startOwnedRebuild(current, Object.values(current.ids), previous, inStore ? before : undefined);
            });

            targets = started!.targets;
            wasComplete = started!.wasComplete;
            await this.writeRestoredEntries(started!.entries);
        });

        // The wallet is restored. Rebuilding `owned` records what it could not
        // read in `ownedIncomplete` instead of failing the recovery, and an
        // identity whose key cannot be found keeps the index it had.
        await this.finishOwnedRebuild(targets!, wasComplete);
        await this.catchUpKeyIndexes();
        return this.loadWallet();
    }

    // A backup made before an identity rotated its keys holds an older key
    // index. Each identity whose document names a later key from the seed
    // takes that index, so that it can sign and decrypt again.
    private async catchUpKeyIndexes(dids?: string[]): Promise<void> {
        const wallet = await this.loadWallet();
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        const raised = new Map<string, number>();

        for (const id of Object.values(wallet.ids)) {
            if (dids && !dids.includes(id.did)) {
                continue;
            }
            try {
                const doc = await this.resolveDID(id.did, { confirm: true });
                const found = this.findKey(hdkey, id, this.getPublicKeyJwk(doc));
                if (found && found.index > id.index) {
                    raised.set(id.did, found.index);
                }
            }
            catch {
                // An identity that cannot be read keeps its index.
            }
        }

        if (raised.size > 0) {
            await this.mutateWallet(async (current) => {
                for (const id of Object.values(current.ids)) {
                    const index = raised.get(id.did);
                    if (index !== undefined && index > id.index) {
                        id.index = index;
                    }
                }
            });
        }
    }

    // The derivation of an identity's key that matches the public key given:
    // its stored index and the ones before it, then up to KEY_SEARCH_AHEAD
    // indexes after it, for a wallet restored from a backup older than the
    // identity's latest key rotation.
    private findKey(hdkey: HDKeyLike, id: IDInfo, publicJwk: EcdsaJwkPublic): { index: number, keypair: EcdsaJwkPair } | null {
        const at = (index: number) => {
            const didkey = hdkey.derive(`m/44'/0'/${id.account}'/0/${index}`);
            const keypair = this.cipher.generateJwk(didkey.privateKey!);
            return keypair.publicJwk.x === publicJwk.x && keypair.publicJwk.y === publicJwk.y ? keypair : null;
        };

        for (const index of keyIndexes(id.index, id.index + KEY_SEARCH_AHEAD)) {
            const keypair = at(index);
            if (keypair) {
                if (index > id.index) {
                    this.keysAhead.set(id.did, index);
                }
                return { index, keypair };
            }
        }
        return null;
    }

    // The first half of rebuilding `owned` for restored identities, run in the
    // mutation that restores them. Until the rebuild finishes, each identity
    // lists every DID of its sources and is listed in `ownedIncomplete`, so
    // nothing is lost if it never does.
    //
    // With `stored`, the wallet before the restore, the lists are in the owned
    // store: an identity's current list is its entries, and a restored list
    // is taken out of the wallet and returned, for writeRestoredEntries to add
    // once the wallet is saved.
    private async startOwnedRebuild(wallet: WalletFile, restored: IDInfo[], previous: WalletFile, stored?: WalletFile): Promise<OwnedStart> {
        const targets: OwnedTarget[] = [];
        const entries: { identity: string, add: string[] }[] = [];
        const incomplete = new Set(wallet.ownedIncomplete ?? []);
        let wasComplete = false;

        if (stored && this.db.owned) {
            // Marked incomplete before the wallet is saved, and complete again
            // once the restored lists are written and the indexes read: a stop
            // in between leaves a store that the next load rebuilds.
            const keys = await this.ownedKeysFor(stored);
            const state = await this.db.owned.getOwnedState();
            wasComplete = !!state?.complete && state.fingerprint === keys.fingerprint;
            await this.db.owned.setOwnedState({ fingerprint: keys.fingerprint, complete: false });
        }

        for (const id of restored) {
            const current = Object.values(previous.ids ?? {}).find(info => this.didMatch(info.did, id.did));
            const currentList = stored ? await this.ownedAssets(stored, { ...id, did: current?.did ?? id.did }) : (current?.owned ?? []);
            const lists = [currentList, id.owned ?? []];
            const provisional = Array.from(new Set(lists.flat()));

            if (stored) {
                entries.push({ identity: id.did, add: id.owned ?? [] });
                delete id.owned;
            }

            // Deletions started since the backup are still waiting, and the
            // index still lists those assets.
            const revoking = Array.from(new Set([...(id.revoking ?? []), ...(current?.revoking ?? [])]));
            if (revoking.length > 0) {
                id.revoking = revoking;
            }

            if (!stored) {
                if (provisional.length > 0) {
                    id.owned = provisional;
                }
                else {
                    delete id.owned;
                }
            }

            incomplete.add(id.did);
            targets.push({ did: id.did, lists, provisional });
        }

        if (incomplete.size > 0) {
            wallet.ownedIncomplete = Array.from(incomplete);
        }
        return { targets, entries, wasComplete };
    }

    // After a restore has been saved: removes the entries of identities the
    // restored wallet does not have, and adds the restored lists, so the store
    // holds every source until the rebuild finishes.
    private async writeRestoredEntries(entries: { identity: string, add: string[] }[]): Promise<void> {
        const wallet = await this.loadStoredWalletInTurn();
        if (wallet.version !== 3 || !this.db.owned) {
            return;
        }
        await this.dropStrayOwned(wallet, await this.ownedKeysFor(wallet));
        await this.changeOwnedEntries(wallet, entries);
    }

    // The second half: read the controller index for each identity, check the
    // other sources against the node, and store the rebuilt lists.
    private async finishOwnedRebuild(targets: OwnedTarget[], wasComplete: boolean): Promise<void> {
        const rebuilt = new Map<string, { index?: string[]; documents: Record<string, DidCidDocument | null> }>();

        for (const target of targets) {
            let index: string[] | undefined;
            try {
                index = await readControllerIndex(this.gatekeeper, target.did);
            }
            catch {
                index = undefined;
            }

            const indexed = new Set(index ?? []);
            const documents: Record<string, DidCidDocument | null> = {};
            for (const did of target.provisional) {
                if (indexed.has(did)) {
                    continue;
                }
                try {
                    documents[did] = await this.resolveDID(did);
                }
                catch {
                    documents[did] = null;
                }
            }

            rebuilt.set(target.did, { index, documents });
        }

        await this.enqueue(async () => {
            const loaded = await this.loadStoredWalletInTurn();
            const inStore = loaded.version === 3 && !!this.db.owned;
            const changes: { identity: string, add: string[], remove: string[] }[] = [];
            let allRead = true;

            await this.mutateInTurn(async (wallet) => {
                const incomplete = new Set(wallet.ownedIncomplete ?? []);

                for (const target of targets) {
                    const id = Object.values(wallet.ids).find(info => info.did === target.did);
                    const found = rebuilt.get(target.did);
                    if (!id || !found) {
                        continue;
                    }

                    // Assets added to the identity while the rebuild ran are kept.
                    const provisional = new Set(target.provisional);
                    const listed = inStore ? await this.ownedAssets(wallet, id) : (id.owned ?? []);
                    const added = listed.filter(did => !provisional.has(did));
                    const owned = rebuildOwned(id.did, {
                        index: found.index,
                        lists: [...target.lists, added],
                        documents: found.documents,
                        revoking: id.revoking,
                    });

                    if (inStore) {
                        const kept = new Set(owned);
                        const present = new Set(listed);
                        changes.push({
                            identity: id.did,
                            add: owned.filter(did => !present.has(did)),
                            remove: listed.filter(did => !kept.has(did)),
                        });
                    }
                    else if (owned.length > 0) {
                        id.owned = owned;
                    }
                    else {
                        delete id.owned;
                    }

                    if (found.index) {
                        incomplete.delete(id.did);
                    }
                    else {
                        allRead = false;
                    }
                }

                if (incomplete.size > 0) {
                    wallet.ownedIncomplete = Array.from(incomplete);
                }
                else {
                    delete wallet.ownedIncomplete;
                }
            });

            if (inStore) {
                const wallet = await this.loadStoredWalletInTurn();
                await this.changeOwnedEntries(wallet, changes);
                // The store holds every list once each restored identity's
                // index was read, and every other identity's list was complete
                // before. A list the index could not be read for is incomplete,
                // and so is the store; fixWallet or the next load rebuilds it.
                const restored = new Set(targets.map(target => target.did));
                const covered = Object.values(wallet.ids).every(id => restored.has(id.did));
                const keys = await this.ownedKeysFor(wallet);
                const state = await this.db.owned!.getOwnedState();
                if (state?.fingerprint === keys.fingerprint || !allRead) {
                    await this.db.owned!.setOwnedState({ fingerprint: keys.fingerprint, complete: allRead && (wasComplete || covered) });
                }
            }
        });
    }

    async listIds(): Promise<string[]> {
        const wallet = await this.loadStoredWallet();
        return Object.keys(wallet.ids);
    }

    async getCurrentId(): Promise<string | undefined> {
        const wallet = await this.loadStoredWallet();
        return wallet.current;
    }

    async setCurrentId(name: string) {
        await this.mutateWallet((wallet) => {
            if (!hasName(wallet.ids, name)) {
                throw new UnknownIDError();
            }
            wallet.current = name;
        });
        return true;
    }

    didMatch(
        did1: string,
        did2: string
    ): boolean {
        const suffix1 = did1.split(':').pop();
        const suffix2 = did2.split(':').pop();

        return (suffix1 === suffix2);
    }

    async fetchIdInfo(id?: string, wallet?: WalletFile): Promise<IDInfo> {
        // Callers should pass in the wallet if they are going to modify and save it later
        if (!wallet) {
            wallet = await this.loadStoredWallet();
        }

        let idInfo = null;

        if (id) {
            if (id.startsWith('did:')) {
                for (const name of Object.keys(wallet.ids)) {
                    const info = wallet.ids[name];

                    if (this.didMatch(id, info.did)) {
                        idInfo = info;
                        break;
                    }
                }
            }
            else if (hasName(wallet.ids, id)) {
                idInfo = wallet.ids[id];
            }
        }
        else {
            if (!wallet.current) {
                throw new KeymasterError('No current ID');
            }

            idInfo = wallet.ids[wallet.current];
        }

        if (!idInfo) {
            throw new UnknownIDError();
        }

        return idInfo;
    }

    // An identity's Nostr key, at the NIP-06 path with the identity's account,
    // so that it is never the key that signs the identity's DID operations.
    private async deriveNostrKeyPair(account: number): Promise<EcdsaJwkPair> {
        const wallet = await this.loadStoredWallet();
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        const nostrkey = hdkey.derive(`m/44'/1237'/${account}'/0/0`);
        return this.cipher.generateJwk(nostrkey.privateKey!);
    }

    async hdKeyPair(): Promise<EcdsaJwkPair> {
        const wallet = await this.loadStoredWallet();
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        return this.cipher.generateJwk(hdkey.privateKey!);
    }

    getPublicKeyJwk(doc: DidCidDocument): EcdsaJwkPublic {
        // TBD Return the right public key, not just the first one
        if (!doc.didDocument) {
            throw new KeymasterError('Missing didDocument.');
        }
        const verificationMethods = doc.didDocument.verificationMethod;
        if (!verificationMethods || verificationMethods.length === 0) {
            throw new KeymasterError('The DID document does not contain any verification methods.');
        }
        const publicKeyJwk = verificationMethods[0].publicKeyJwk;
        if (!publicKeyJwk) {
            throw new KeymasterError('The publicKeyJwk is missing in the first verification method.');
        }
        if (publicKeyJwk.kty !== 'EC') {
            throw new KeymasterError('The first verification method is not a secp256k1 key.');
        }
        return publicKeyJwk;
    }

    async fetchKeyPair(name?: string): Promise<EcdsaJwkPair | null> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(name);
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        const doc = await this.resolveDID(id.did, { confirm: true });
        return this.findKey(hdkey, id, this.getPublicKeyJwk(doc))?.keypair ?? null;
    }

    async createAsset(
        data: unknown,
        options: CreateAssetOptions = {}
    ): Promise<string> {
        let { registry = this.defaultRegistry, controller, validUntil, alias } = options;

        if (validUntil) {
            const validate = new Date(validUntil);

            if (isNaN(validate.getTime())) {
                throw new InvalidParameterError('options.validUntil');
            }
        }

        // An alias that is given is checked, empty or not; one that is not
        // given, or is null as JSON sends it, means no alias.
        const aliased = alias !== undefined && alias !== null;

        if (aliased) {
            const wallet = await this.loadStoredWallet();
            this.validateAlias(alias, wallet, 'alias');
        }

        if (!data) {
            throw new InvalidParameterError('data');
        }

        const id = await this.fetchIdInfo(controller);

        // Gatekeeper rejects an asset operation whose controller is registered `local` unless the
        // operation is `local` too, so a local agent's assets are downgraded to `local` rather
        // than submitted and refused. Resolve confirmed, as Gatekeeper does, so a pending
        // change-registry doesn't let a mismatch through.
        const controllerDoc = await this.resolveDID(id.did, { confirm: true });

        if (controllerDoc.didDocumentRegistration?.registry === 'local') {
            registry = 'local';
        }

        const block = await this.gatekeeper.getBlock(registry);
        const blockid = block?.hash;

        const operation: Operation = {
            type: "create",
            created: new Date().toISOString(),
            blockid,
            registration: {
                version: 1,
                type: "asset",
                registry,
                validUntil
            },
            controller: id.did,
            data,
        };

        const signed = await this.addOperationProof(operation, controller);
        const did = await this.gatekeeper.createDID(signed);

        // Keep assets that will be garbage-collected out of the owned list
        if (!validUntil) {
            await this.addToOwned(did, id.did);
        }

        if (aliased) {
            await this.addAlias(alias!, did);
        }

        return did;
    }

    async cloneAsset(
        id: string,
        options: CreateAssetOptions = {}
    ): Promise<string> {
        const assetDoc = await this.resolveDID(id);

        if (assetDoc.didDocumentRegistration?.type !== 'asset') {
            throw new InvalidParameterError('id');
        }

        const assetData = assetDoc.didDocumentData || {};
        const cloneData = { ...assetData, cloned: assetDoc.didDocument!.id };

        return this.createAsset(cloneData, options);
    }

    async generateImageAsset(filename: string, buffer: Buffer): Promise<ImageFileAsset> {
        let metadata;

        try {
            metadata = imageSize(buffer);
        }
        catch (error) {
            throw new InvalidParameterError('buffer');
        }

        const cid = await this.gatekeeper.addData(buffer);

        const file: FileAsset = {
            cid,
            filename,
            type: `image/${metadata.type}`,
            bytes: buffer.length,
        };

        const image: ImageAsset = {
            width: metadata.width!,
            height: metadata.height!,
        };

        return { file, image };
    }

    async createImage(
        buffer: Buffer,
        options: FileAssetOptions = {}
    ): Promise<string> {
        const filename = options.filename || 'image';
        const { file, image } = await this.generateImageAsset(filename, buffer);

        return this.createAsset({ file, image }, options);
    }

    async updateImage(
        id: string,
        buffer: Buffer,
        options: FileAssetOptions = {}
    ): Promise<boolean> {
        const filename = options.filename || 'image';
        const { file, image } = await this.generateImageAsset(filename, buffer);

        return this.mergeData(id, { file, image });
    }

    async getImage(id: string): Promise<ImageFileAsset | null> {
        const asset = await this.resolveAsset(id) as { file?: FileAsset; image?: ImageAsset };

        if (!asset.file || !asset.file.cid || !asset.image) {
            return null;
        }

        const buffer = await this.gatekeeper.getData(asset.file.cid);
        if (buffer) {
            asset.file.data = buffer;
        }

        return { file: asset.file, image: asset.image };
    }

    async testImage(id: string): Promise<boolean> {
        try {
            const image = await this.getImage(id);
            return image !== null;
        }
        catch (error) {
            return false;
        }
    }

    async getMimeType(buffer: Buffer): Promise<string> {
        // Try magic number detection
        const result = await fileTypeFromBuffer(buffer);
        if (result) return result.mime;

        // Convert to UTF-8 string if decodable
        const text = buffer.toString('utf8');

        // Check for JSON
        try {
            JSON.parse(text);
            return 'application/json';
        } catch { }

        // Default to plain text if printable ASCII
        // eslint-disable-next-line
        if (/^[\x09\x0A\x0D\x20-\x7E]*$/.test(text.replace(/\n/g, ''))) {
            return 'text/plain';
        }

        // Fallback
        return 'application/octet-stream';
    }

    async generateFileAsset(
        filename: string,
        buffer: Buffer,
    ): Promise<FileAsset> {
        const cid = await this.gatekeeper.addData(buffer);
        const type = await this.getMimeType(buffer);

        const file: FileAsset = {
            cid,
            filename,
            type,
            bytes: buffer.length,
        };

        return file;
    }

    async createFile(
        buffer: Buffer,
        options: FileAssetOptions = {}
    ): Promise<string> {
        const filename = options.filename || 'file';
        const file = await this.generateFileAsset(filename, buffer);

        return this.createAsset({ file }, options);
    }

    async updateFile(
        id: string,
        buffer: Buffer,
        options: FileAssetOptions = {}
    ): Promise<boolean> {
        const filename = options.filename || 'file';
        const file = await this.generateFileAsset(filename, buffer);

        return this.mergeData(id, { file });
    }

    async generateFileAssetFromStream(
        filename: string,
        stream: AsyncIterable<Uint8Array>,
        contentType: string,
        bytes: number,
    ): Promise<FileAsset> {
        let counted = 0;
        let source = stream;
        const node = stream as { pipe?: unknown; pause?: () => void; on?: (event: string, listener: (chunk: Uint8Array) => void) => void };

        // The stream is counted only when its size was not given; one whose
        // size was given is handed on untouched.
        if (!bytes) {
            if (typeof node.pipe === 'function' && typeof node.pause === 'function' && typeof node.on === 'function') {
                // A Node stream is handed on as it is: the Gatekeeper client pipes
                // it into its request, and would not send a generator. It is paused
                // first so that listening for its chunks does not start it flowing
                // before the Gatekeeper reads it; a pipe or a read resumes it.
                node.pause();
                node.on('data', chunk => { counted += chunk.length; });
            } else {
                source = (async function* () {
                    for await (const chunk of stream) {
                        counted += chunk.length;
                        yield chunk;
                    }
                })();
            }
        }

        const cid = await this.gatekeeper.addDataStream(source);

        return { cid, filename, type: contentType, bytes: bytes || counted };
    }

    async createFileStream(
        stream: AsyncIterable<Uint8Array>,
        options: FileAssetOptions = {}
    ): Promise<string> {
        const filename = options.filename || 'file';
        const contentType = options.contentType || 'application/octet-stream';
        const bytes = options.bytes || 0;
        const file = await this.generateFileAssetFromStream(filename, stream, contentType, bytes);

        return this.createAsset({ file }, options);
    }

    async updateFileStream(
        id: string,
        stream: AsyncIterable<Uint8Array>,
        options: FileAssetOptions = {}
    ): Promise<boolean> {
        const filename = options.filename || 'file';
        const contentType = options.contentType || 'application/octet-stream';
        const bytes = options.bytes || 0;
        const file = await this.generateFileAssetFromStream(filename, stream, contentType, bytes);

        return this.mergeData(id, { file });
    }

    async getFile(id: string): Promise<FileAsset | null> {
        const asset = await this.resolveAsset(id) as { file?: FileAsset };
        const file = asset.file;

        if (!file || !file.cid) {
            return null;
        }

        const buffer = await this.gatekeeper.getData(file.cid);
        if (buffer) {
            file.data = buffer;
        }

        return file;
    }

    async testFile(id: string): Promise<boolean> {
        try {
            const file = await this.getFile(id);
            return file !== null;
        }
        catch (error) {
            return false;
        }
    }

    async encryptMessage(
        msg: string,
        receiver: string,
        options: EncryptOptions = {}
    ): Promise<string> {
        const {
            encryptForSender = true,
            includeHash = false,
        } = options;

        // The sender is the identity that will control the asset.
        const senderKeypair = await this.fetchKeyPair(options.controller);
        if (!senderKeypair) {
            throw new KeymasterError('No valid sender keypair');
        }

        const doc = await this.resolveDID(receiver, { confirm: true });
        const receivePublicJwk = this.getPublicKeyJwk(doc);

        const cipher_sender = encryptForSender ? this.cipher.encryptMessage(senderKeypair.publicJwk, msg) : null;
        const cipher_receiver = this.cipher.encryptMessage(receivePublicJwk, msg);
        const cipher_hash = includeHash ? this.cipher.hashMessage(msg) : null;

        const encrypted: EncryptedMessage = {
            cipher_hash,
            cipher_sender,
            cipher_receiver,
        }

        return await this.createAsset({ encrypted }, options);
    }

    private async decryptWithDerivedKeys(wallet: WalletFile, id: IDInfo, senderPublicJwk: EcdsaJwkPublic, ciphertext: string): Promise<string> {
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);

        for (const index of keyIndexes(id.index, this.keysAhead.get(id.did))) {
            const didkey = hdkey.derive(`m/44'/0'/${id.account}'/0/${index}`);
            const receiverKeypair = this.cipher.generateJwk(didkey.privateKey!);
            try {
                return this.cipher.decryptMessage(receiverKeypair.privateJwk, ciphertext, senderPublicJwk);
            }
            catch {
                // Not this key; try the next.
            }
        }

        throw new KeymasterError("ID can't decrypt ciphertext");
    }

    async decryptMessage(did: string, identity?: string): Promise<string> {
        return this.decryptResolvedMessage(await this.resolveDID(did), identity);
    }

    // Decrypts as the identity named, or the current identity.
    private async decryptResolvedMessage(msgDoc: DidCidDocument, identity?: string): Promise<string> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(identity);

        const asset = msgDoc.didDocumentData;

        if (!asset) {
            throw new InvalidParameterError('did not encrypted');
        }

        const castAsset = asset as { encrypted?: EncryptedMessage, cipher_hash?: string };
        if (!castAsset.encrypted && !castAsset.cipher_hash) {
            throw new InvalidParameterError('did not encrypted');
        }

        const crypt = (castAsset.encrypted ? castAsset.encrypted : castAsset) as EncryptedMessage;

        // Derive sender and created from the message DID document,
        // falling back to fields in the asset for legacy messages
        const sender = crypt.sender || msgDoc.didDocument?.controller;
        const created = crypt.created || msgDoc.didDocumentMetadata?.created;

        if (!sender) {
            throw new InvalidParameterError('Sender DID could not be determined from message or DID document');
        }

        const senderDoc = await this.resolveDID(sender, { confirm: true, versionTime: created });
        const senderPublicJwk = this.getPublicKeyJwk(senderDoc);

        const ciphertext = (sender === id.did && crypt.cipher_sender) ? crypt.cipher_sender : crypt.cipher_receiver;
        return await this.decryptWithDerivedKeys(wallet, id, senderPublicJwk, ciphertext!);
    }

    async encryptJSON(
        json: unknown,
        did: string,
        options: EncryptOptions = {}
    ): Promise<string> {
        const plaintext = JSON.stringify(json);
        return this.encryptMessage(plaintext, did, options);
    }

    async decryptJSON(did: string, identity?: string): Promise<unknown> {
        return this.parseDecryptedJSON(await this.decryptMessage(did, identity));
    }

    private async decryptResolvedJSON(msgDoc: DidCidDocument, identity?: string): Promise<unknown> {
        return this.parseDecryptedJSON(await this.decryptResolvedMessage(msgDoc, identity));
    }

    private parseDecryptedJSON(plaintext: string): unknown {
        try {
            return JSON.parse(plaintext);
        }
        catch (error) {
            throw new InvalidParameterError('did not encrypted JSON');
        }
    }

    // DID operations, which both gatekeeper ports validate. verifyProofFormat
    // takes a single proof, so an operation never carries a proof set however
    // many keys its signer has published.
    private async addOperationProof<T extends object>(
        obj: T,
        controller?: string,
    ): Promise<T & { proof: OperationProof }> {
        const signer = await this.proofSigner(obj, controller);

        return { ...obj, proof: this.operationProof(obj, signer) };
    }

    // Every operation proof a wallet writes comes from here. Most callers
    // reach it through `addOperationProof`; the ones that cannot pass their own
    // signer, because a create-agent operation would have to resolve a DID that
    // does not exist yet and signs with its own new key under the relative
    // `#key-1`.
    private operationProof<T extends object>(
        obj: T,
        signer: { verificationMethod: string, keypair: EcdsaJwkPair },
    ): OperationProof {
        const config: ArchonEcdsaOperationProof = {
            type: 'DataIntegrityProof',
            cryptosuite: ARCHON_SECP256K1_CRYPTOSUITE,
            created: new Date().toISOString(),
            verificationMethod: signer.verificationMethod,
            // What the operation does: exercise control over a DID document.
            // `authentication` would say the signer is proving they are the
            // subject, which is a different claim and the one every operation
            // anchored before this made.
            proofPurpose: 'capabilityInvocation',
            proofValue: '',
        };

        const { proofValue, ...unsigned } = config;
        void proofValue;

        return {
            ...unsigned,
            proofValue: this.signProofValue(
                () => this.cipher.hashMessage(this.dataIntegrityPayload(obj, config)),
                signer.keypair),
        };
    }

    // The corrected name for the secp256k1 suite. EcdsaSecp256k1Signature2019
    // is a registered type whose specification requires RDF canonicalization
    // and a `jws` member; this signs JCS-canonical bytes and carries
    // `proofValue`, so a verifier applying that specification fails on a proof
    // that is in fact sound. Credentials therefore carry the Data Integrity
    // form under a suite name Archon defines -- see docs/scheme.md.
    // Unregistered because no registered cryptosuite covers secp256k1, so an
    // outside verifier skips it and checks the eddsa-jcs-2022 proof beside it.
    private async archonEcdsaJcs2019Proof<T extends object>(
        obj: T,
        controller?: string,
        proofPurpose: ProofPurpose = "assertionMethod"
    ): Promise<T & { proof: DataIntegrityProof }> {
        const signer = await this.proofSigner(obj, controller);

        const config: DataIntegrityProof = {
            type: 'DataIntegrityProof',
            cryptosuite: ARCHON_SECP256K1_CRYPTOSUITE,
            created: new Date().toISOString(),
            verificationMethod: signer.verificationMethod,
            proofPurpose,
            proofValue: '',
        };

        const context = (obj as { '@context'?: string[] })['@context'];

        if (context !== undefined) {
            config['@context'] = context;
        }

        const { proofValue, ...unsigned } = config;
        void proofValue;

        return {
            ...obj,
            proof: {
                ...unsigned as DataIntegrityProof,
                // secp256k1 signs a 32-byte digest where Ed25519 takes the
                // message, so the two concatenated digests are hashed once
                // more to give one.
                proofValue: this.signProofValue(
                    () => this.cipher.hashMessage(this.dataIntegrityPayload(obj, unsigned as DataIntegrityProof)),
                    signer.keypair),
            },
        };
    }

    // A non-serializable object reaches canonicalization as a throw, which is
    // a bad parameter rather than an internal failure.
    private signProofValue(digest: () => string, keypair: EcdsaJwkPair): string {
        try {
            return hexToBase64url(this.cipher.signHash(digest(), keypair.privateJwk));
        }
        catch {
            throw new InvalidParameterError('obj');
        }
    }

    // The signing identity's key and the DID URL naming it.
    private async proofSigner(
        obj: object,
        controller: string | undefined,
    ): Promise<{ verificationMethod: string, keypair: EcdsaJwkPair }> {
        if (obj == null) {
            throw new InvalidParameterError('obj');
        }

        // Fetches current ID if name is missing
        const id = await this.fetchIdInfo(controller);
        const keypair = await this.fetchKeyPair(controller);

        if (!keypair) {
            throw new KeymasterError('addProof: no keypair');
        }

        // Get the key fragment from the DID document
        const doc = await this.resolveDID(id.did, { confirm: true });
        const keyFragment = doc.didDocument?.verificationMethod?.[0]?.id || '#key-1';

        return { verificationMethod: this.absoluteKeyId(keyFragment, id.did), keypair };
    }

    async addProof<T extends object>(
        obj: T,
        controller?: string,
        proofPurpose: ProofPurpose = "assertionMethod"
    ): Promise<T & { proof: CredentialProof | CredentialProof[] }> {
        const secp = await this.archonEcdsaJcs2019Proof(obj, controller, proofPurpose);
        const eddsa = await this.eddsaJcs2022Proof(obj, controller, proofPurpose);

        // A single object while the signer has published no assertion key, so
        // an identity that never opts in keeps the shape it had: one proof,
        // not a set of one.
        if (!eddsa) {
            return secp;
        }

        return { ...secp, proof: [secp.proof, eddsa] };
    }

    // The proof a did:webvh or did:key verifier can check. Returns nothing when
    // the signer has not published an assertion key, which is every identity
    // until it calls publishAssertionKey.
    private async eddsaJcs2022Proof(
        obj: object,
        controller: string | undefined,
        proofPurpose: ProofPurpose,
    ): Promise<DataIntegrityProof | null> {
        const id = await this.fetchIdInfo(controller);
        const doc = await this.resolveDID(id.did, { confirm: true });
        const vmId = `${id.did}#key-assertion-1`;
        const vm = this.findVerificationMethod(doc, vmId);

        if (!vm?.publicKeyMultibase) {
            return null;
        }

        // publishAssertionKey lists the key under assertionMethod alone, so for
        // any other purpose this key is unauthorized and the proof it produced
        // would be one no verifier accepts -- including this class's own.
        if (!this.authorizedForPurpose(doc, { verificationMethod: vmId, proofPurpose })) {
            return null;
        }

        const keypair = await this.fetchAssertionKeyPair(controller);

        // The published key is what a verifier will resolve, so a derivation
        // that no longer matches it would produce a proof nobody can check.
        // Silent rather than fatal: the secp256k1 proof still stands, and this
        // is the shape a wallet restored under a different scheme would take.
        if (vm.publicKeyMultibase !== ed25519PublicKeyToMultikey(base64url.baseDecode(keypair.publicJwk.x))) {
            return null;
        }

        const config: DataIntegrityProof = {
            type: 'DataIntegrityProof',
            cryptosuite: 'eddsa-jcs-2022',
            created: new Date().toISOString(),
            verificationMethod: vmId,
            proofPurpose,
            proofValue: '',
        };

        // Create Proof step 2: the proof carries the context of the document it
        // secures. Omitted when the document declares none, as a signed file may.
        const context = (obj as { '@context'?: string[] })['@context'];

        if (context !== undefined) {
            config['@context'] = context;
        }

        const { proofValue, ...unsigned } = config;
        void proofValue;
        const payload = this.dataIntegrityPayload(obj, unsigned as DataIntegrityProof);

        return {
            ...unsigned as DataIntegrityProof,
            proofValue: bytesToMultibase(this.cipher.signEd25519(payload, keypair.privateJwk)),
        };
    }

    // The key a proof names, for verification only. Deliberately not
    // getPublicKeyJwk, which five callers use to reach the identity key for
    // encryption -- making that one proof-aware would hand them the wrong key.
    // A verification method may sign for a purpose only if the document lists
    // it under that relationship. Without this a key published for
    // authentication alone can produce a proof claiming assertionMethod, and
    // the signature checks out because the key is genuinely the subject's.
    private authorizedForPurpose(
        doc: DidCidDocument,
        proof: Pick<CredentialProof, 'verificationMethod' | 'proofPurpose'>,
    ): boolean {
        const did = doc.didDocument?.id;

        if (!did) {
            return false;
        }

        // Proofs are untrusted JSON, so the declared purpose is checked rather
        // than defaulted: anything else falling through to assertionMethod
        // lets an unsupported purpose pass on an assertion key.
        if (proof.proofPurpose !== 'assertionMethod' && proof.proofPurpose !== 'authentication') {
            return false;
        }

        const refs = proof.proofPurpose === 'authentication'
            ? doc.didDocument?.authentication
            : doc.didDocument?.assertionMethod;

        const target = this.absoluteKeyId(proof.verificationMethod, did);

        return (refs || []).some(ref => this.absoluteKeyId(ref, did) === target);
    }

    private resolveProofKey(doc: DidCidDocument, proof: CredentialProof):
        { curve: 'secp256k1', jwk: EcdsaJwkPublic } | { curve: 'Ed25519', key: Uint8Array } | null {
        if (!this.authorizedForPurpose(doc, proof)) {
            return null;
        }

        const vm = this.findVerificationMethod(doc, proof.verificationMethod);

        if (!vm) {
            // Credentials issued before any of this named `#key-1` while the
            // document listed one method, and resolution is at the proof's own
            // versionTime, so this should not fire -- but a legacy proof keeps
            // the behaviour it was written under rather than failing.
            if (proof.type === 'EcdsaSecp256k1Signature2019') {
                const jwk = doc.didDocument?.verificationMethod?.[0]?.publicKeyJwk;
                return jwk && jwk.kty === 'EC' ? { curve: 'secp256k1', jwk: jwk as EcdsaJwkPublic } : null;
            }
            return null;
        }

        if (vm.publicKeyMultibase) {
            try {
                return { curve: 'Ed25519', key: multikeyToEd25519PublicKey(vm.publicKeyMultibase) };
            }
            catch {
                return null;
            }
        }

        return vm.publicKeyJwk?.kty === 'EC'
            ? { curve: 'secp256k1', jwk: vm.publicKeyJwk as EcdsaJwkPublic }
            : null;
    }

    // eddsa-jcs-2022: sha256 of the canonical proof config, then sha256 of the
    // canonical document, concatenated. The config is the proof without its
    // proofValue, and it carries the document's @context, so the context is
    // signed too.
    //
    // Shared by both cryptosuites. Binding the configuration is what makes
    // `created` and `proofPurpose` unforgeable: the legacy
    // EcdsaSecp256k1Signature2019 payload omits it, so on those proofs both
    // members can be altered without breaking the signature.
    private dataIntegrityPayload(
        unsecured: unknown,
        // Whatever carries a proofValue: credentials and operations share the
        // construction but not their proof types, since the purposes they may
        // claim differ.
        proof: { proofValue: string },
    ): Uint8Array {
        const { proofValue, ...config } = proof;
        void proofValue;
        const digests = this.cipher.hashJSON(config) + this.cipher.hashJSON(unsecured);

        return Uint8Array.from(Buffer.from(digests, 'hex'));
    }

    // Create Proof sets the proof's @context from the document it secures, so
    // the two agreeing is part of the suite rather than a coincidence. The
    // proof config is canonicalized as given, which means a proof deliberately
    // signed over a different context would verify here while a verifier that
    // rebuilds the config from the document rejects it. Refused outright, and
    // for a reason a caller can act on rather than an opaque bad signature.
    private contextAgrees(unsecured: any, proof: DataIntegrityProof): boolean {
        // Absence agrees only with absence. Create Proof copies the document's
        // context into the config whenever the document declares one, so a
        // proof that omits it over a document that has one was built outside
        // the suite -- and a conforming verifier, rebuilding the config from
        // the document, rejects it.
        return this.cipher.canonicalizeJSON(proof['@context']) === this.cipher.canonicalizeJSON(unsecured?.['@context']);
    }

    private supportedProof(proof: CredentialProof): boolean {
        if (proof.type === 'EcdsaSecp256k1Signature2019') {
            return true;
        }

        return proof.type === 'DataIntegrityProof'
            && (proof.cryptosuite === 'eddsa-jcs-2022' || proof.cryptosuite === ARCHON_SECP256K1_CRYPTOSUITE);
    }

    private verifyOneProof(unsecured: unknown, proof: CredentialProof, doc: DidCidDocument): boolean {
        const resolved = this.resolveProofKey(doc, proof);

        if (!resolved) {
            return false;
        }

        try {
            if (proof.type === 'DataIntegrityProof' && proof.cryptosuite === 'eddsa-jcs-2022') {
                return this.contextAgrees(unsecured, proof) && resolved.curve === 'Ed25519' && this.cipher.verifyEd25519(
                    this.dataIntegrityPayload(unsecured, proof),
                    multibaseToBytes(proof.proofValue),
                    { kty: 'OKP', crv: 'Ed25519', x: base64url.baseEncode(resolved.key) },
                );
            }

            if (proof.type === 'DataIntegrityProof' && proof.cryptosuite === ARCHON_SECP256K1_CRYPTOSUITE) {
                return this.contextAgrees(unsecured, proof) && resolved.curve === 'secp256k1' && this.cipher.verifySig(
                    this.cipher.hashMessage(this.dataIntegrityPayload(unsecured, proof)),
                    base64urlToHex(proof.proofValue),
                    resolved.jwk);
            }

            // The legacy label signs the document alone, with the proof
            // configuration outside the signature. Every credential and
            // operation issued before the suite was named carries it and they
            // are immutable, so it is verified as it was written rather than
            // corrected in place.
            if (proof.type === 'EcdsaSecp256k1Signature2019') {
                return resolved.curve === 'secp256k1' && this.cipher.verifySig(
                    this.cipher.hashJSON(unsecured), base64urlToHex(proof.proofValue), resolved.jwk);
            }
        }
        catch {
            return false;
        }

        // An unrecognised cryptosuite is somebody else's, not a failure of ours.
        return false;
    }

    // verifyProof accepts a proof by any resolvable key. This requires one by
    // the given signer, as a credential's issuer must be.
    private async verifyProofBy<T extends PossiblyProofed>(obj: T, signer: string): Promise<boolean> {
        const proofs = proofsOf(obj).filter(proof => proof?.verificationMethod?.split('#')[0] === signer);

        if (proofs.length === 0) {
            return false;
        }

        return this.verifyProof({ ...obj, proof: proofs.length === 1 ? proofs[0] : proofs });
    }

    async verifyProof<T extends PossiblyProofed>(obj: T): Promise<boolean> {
        const proofs = proofsOf(obj);

        if (proofs.length === 0) {
            return false;
        }

        const unsecured = JSON.parse(JSON.stringify(obj));
        delete unsecured.proof;

        // One verifying proof is enough. A document may carry a suite this
        // build does not implement alongside one it does, and refusing it for
        // the former would make Archon unable to read a credential that is
        // perfectly valid.
        for (const proof of proofs) {
            // Suite first to avoid resolving for a proof that cannot be
            // checked anyway -- resolution is I/O, and a set may carry several
            // foreign proofs. Resolution failure is caught below rather than
            // prevented here: a supported suite can name an issuer this node
            // cannot reach, and that must not take the rest of the set with it.
            if (!proof?.verificationMethod || !this.supportedProof(proof)) {
                continue;
            }

            const [signerDid] = proof.verificationMethod.split('#');
            let doc: DidCidDocument;

            try {
                doc = await this.resolveDID(signerDid, { versionTime: proof.created });
            }
            catch {
                continue;
            }

            if (this.verifyOneProof(unsecured, proof, doc)) {
                return true;
            }
        }

        return false;
    }

    async checkDID(id: string): Promise<CheckDIDResult> {
        const did = await this.lookupDID(id);
        return this.inspectDID(did, await this.resolveDID(did));
    }

    private async inspectDID(did: string, current: DidCidDocument): Promise<CheckDIDResult> {
        const result: CheckDIDResult = {
            did,
            type: current.didDocumentRegistration?.type,
            versionId: current.didDocumentMetadata?.versionId,
            confirmed: current.didDocumentMetadata?.confirmed === true,
            issues: [], changes: null, canRepair: false,
        };
        if (current.didDocumentMetadata?.deactivated) {
            result.issues.push({ code: 'deactivated', message: 'Deactivated DIDs cannot be repaired.' });
            return result;
        }
        const document = current.didDocument;
        if (result.type === 'asset') {
            const controller = document?.controller;
            if (controller) {
                const agent = await this.checkDID(controller);
                if (agent.issues.length) {
                    result.issues.push({
                        code: agent.canRepair ? 'controller-needs-repair' : 'controller-repair-unavailable',
                        relatedDid: controller,
                        message: agent.canRepair ? 'Check and repair the controlling agent separately.'
                            : `Controller repair unavailable: ${agent.reason || agent.issues.map(issue => issue.message).join(' ')}`,
                    });
                }
            }
            return result;
        }
        if (result.type !== 'agent' || !document) {
            return result;
        }
        // Keymaster signs operations with the first verification method. Other
        // published credential/encryption keys do not gain operation authority.
        const methods = document.verificationMethod || [];
        const signer = methods[0];
        if (!signer?.id) {
            result.issues.push({ code: 'missing-operation-key', message: 'No operation-signing method is published.' });
            return result;
        }
        const target = this.absoluteKeyId(signer.id, did);
        if (!target.startsWith('did:') || !target.includes('#')) {
            result.issues.push({ code: 'unsupported-operation-key',
                message: 'The operation-signing method must be a DID URL or a #fragment reference.' });
            return result;
        }
        const published = new Set(methods.flatMap(vm => vm.id ? [this.absoluteKeyId(vm.id, did)] : []));
        const refs = document.capabilityInvocation || [];
        const valid = refs.filter(ref => published.has(this.absoluteKeyId(ref, did)));
        if (valid.length !== refs.length) {
            result.issues.push({ code: 'stale-operation-permissions', message: 'Remove capabilityInvocation references to unpublished methods.' });
        }
        if (!valid.some(ref => this.absoluteKeyId(ref, did) === target)) {
            result.issues.push({ code: 'missing-operation-permission', message: 'Authorize the operation-signing method in capabilityInvocation.' });
            valid.push(signer.id);
        }
        // An identity of this wallet whose current key the wallet cannot derive
        // cannot sign, however well formed its document is.
        let ids: IDInfo[] = [];
        try {
            ids = Object.values((await this.loadWallet()).ids);
        }
        catch {
            // A Keymaster with no wallet holds no identity.
        }
        if (ids.some(id => id.did === did)) {
            let keypair: EcdsaJwkPair | null = null;
            try {
                keypair = await this.fetchKeyPair(did);
            }
            catch {
                keypair = null;
            }
            if (!keypair) {
                result.issues.push({ code: 'operation-key-unavailable',
                    message: 'This wallet cannot sign with the current operation key. Recover the wallet from a backup made after the key was last rotated.' });
            }
        }
        if (!result.issues.length) {
            return result;
        }
        if (!result.confirmed) {
            result.reason = 'Wait for the current document to be confirmed before repairing it.';
            return result;
        }
        try {
            const keypair = await this.fetchKeyPair(did);
            const key = signer.publicKeyJwk;
            if (!keypair || key?.kty !== 'EC' || key.crv !== 'secp256k1'
                || key.x !== keypair.publicJwk.x || key.y !== keypair.publicJwk.y) {
                result.reason = 'The wallet cannot sign with the current operation key.';
                return result;
            }
        } catch {
            result.reason = 'The current operation-signing key is unavailable in this wallet.';
            return result;
        }
        result.changes = { didDocument: { ...document, capabilityInvocation: valid } };
        result.canRepair = true;
        return result;
    }

    async repairDID(id: string): Promise<RepairDIDResult> {
        const did = await this.lookupDID(id);
        const current = await this.resolveDID(did);
        const report = await this.inspectDID(did, current);
        if (!report.issues.length) {
            return { ...report, submitted: false };
        }
        if (!report.canRepair || !report.changes) {
            throw new KeymasterError(report.reason || report.issues[0].message);
        }
        // Sign against the inspected predecessor, never overwrite a newer
        // document by re-resolving its predecessor after preparing the repair.
        const submitted = await this.updateFromDocument(did, report.changes, current);
        if (!submitted) {
            throw new KeymasterError('DID repair was not accepted.');
        }
        return { ...await this.checkDID(did), submitted };
    }

    async updateDID(id: string, doc: DidCidDocument): Promise<boolean> {
        const did = await this.lookupDID(id);
        const current = await this.resolveDID(did);
        return this.updateFromDocument(did, doc, current);
    }

    private async updateFromDocument(did: string, doc: DidCidDocument, current: DidCidDocument): Promise<boolean> {
        const previd = current.didDocumentMetadata?.versionId;

        // Strip metadata fields from the update doc
        delete doc.didDocumentMetadata;
        delete doc.didResolutionMetadata;

        const block = await this.gatekeeper.getBlock(current.didDocumentRegistration!.registry);
        const blockid = block?.hash;

        const operation: Operation = {
            type: "update",
            did,
            previd,
            blockid,
            doc,
        };

        let controller;

        if (current.didDocumentRegistration?.type === 'agent') {
            controller = current.didDocument?.id;
        }
        else if (current.didDocumentRegistration?.type === 'asset') {
            controller = current.didDocument?.controller;
        }

        const signed = await this.addOperationProof(operation, controller);
        return this.gatekeeper.updateDID(signed);
    }

    async revokeDID(id: string): Promise<boolean> {
        const did = await this.lookupDID(id);
        const current = await this.resolveDID(did);
        const previd = current.didDocumentMetadata?.versionId;
        const block = await this.gatekeeper.getBlock(current.didDocumentRegistration!.registry);
        const blockid = block?.hash;

        const operation: Operation = {
            type: "delete",
            did,
            previd,
            blockid
        };

        let controller;

        if (current.didDocumentRegistration?.type === 'agent') {
            controller = current.didDocument?.id;
        }
        else if (current.didDocumentRegistration?.type === 'asset') {
            controller = current.didDocument?.controller;
        }

        const signed = await this.addOperationProof(operation, controller);

        const ok = await this.gatekeeper.deleteDID(signed);

        // Only an asset is owned. An agent may name itself as its controller.
        if (ok && current.didDocumentRegistration?.type === 'asset' && current.didDocument?.controller) {
            const owner = current.didDocument.controller;
            const registry = current.didDocumentRegistration.registry;

            // On a chain registry the deletion takes effect once it is anchored.
            // The asset is remembered until then, for listRevocations.
            if (registry && !UNANCHORED_REGISTRIES.includes(registry)) {
                await this.addToRevoking(did, owner);
            }

            await this.removeFromOwned(did, owner);
        }

        return ok;
    }

    private async addToRevoking(did: string, owner: string): Promise<void> {
        await this.mutateWallet(async (wallet) => {
            const id = await this.fetchIdInfo(owner, wallet);
            const revoking = new Set(id.revoking);
            revoking.add(did);
            id.revoking = Array.from(revoking);
        });
    }

    // The assets of an identity whose deletion a node has accepted and their
    // chain registry has yet to anchor.
    //
    // An entry leaves the wallet's record, and is not returned, once its
    // deletion is anchored on its registry: the resolved version names that
    // registry as its chain and has the height and time of a block. `confirmed`
    // is not that. An entry the node resolves as live lost its deletion to
    // another change. It is returned once as `displaced` and leaves the record;
    // if the identity still controls the asset, it goes back among the assets
    // listAssets returns. An entry the node cannot resolve stays, as
    // `unresolved`.
    async listRevocations(owner?: string): Promise<AssetRevocation[]> {
        const id = await this.fetchIdInfo(owner);
        const revocations: AssetRevocation[] = [];
        const settled: string[] = [];
        const restored: string[] = [];

        for (const did of id.revoking ?? []) {
            let doc: DidCidDocument;

            try {
                doc = await this.resolveDID(did);
            }
            catch {
                revocations.push({ did, status: 'unresolved' });
                continue;
            }

            const metadata = doc.didDocumentMetadata;
            const registry = doc.didDocumentRegistration?.registry;
            const { height, timeISO } = metadata?.timestamp?.upperBound ?? {};

            if (!metadata?.deactivated) {
                revocations.push({ did, ...(registry ? { registry } : {}), status: 'displaced' });
                settled.push(did);
                if (doc.didDocumentRegistration?.type === 'asset'
                    && this.didMatch(doc.didDocument?.controller ?? '', id.did)) {
                    restored.push(did);
                }
            }
            else if (registry && metadata.timestamp?.chain === registry
                && Number.isSafeInteger(height) && typeof timeISO === 'string') {
                settled.push(did);
            }
            else {
                revocations.push({ did, ...(registry ? { registry } : {}), status: 'pending' });
            }
        }

        if (settled.length > 0) {
            await this.enqueue(async () => {
                // Back among the owned assets first, and only then out of
                // `revoking`, so a stop between the two leaves it in one.
                const loaded = await this.loadStoredWalletInTurn();
                const inStore = loaded.version === 3 && !!this.db.owned;
                if (inStore && restored.length > 0) {
                    const info = await this.fetchIdInfo(id.did, loaded);
                    await this.changeOwnedEntries(loaded, [{ identity: info.did, add: restored }]);
                }

                await this.mutateInTurn(async (wallet) => {
                    const info = await this.fetchIdInfo(id.did, wallet);

                    info.revoking = (info.revoking ?? []).filter(did => !settled.includes(did));
                    if (info.revoking.length === 0) {
                        delete info.revoking;
                    }
                    if (!inStore && restored.length > 0) {
                        info.owned = Array.from(new Set([...(info.owned ?? []), ...restored]));
                    }
                });
            });
        }

        return revocations;
    }

    // Grant methods (see grants.ts)
    createGrant(named: string, options: CreateGrantOptions = {}): Promise<string> { return this.grants.createGrant(named, options); }
    listGrants(owner?: string): Promise<GrantInfo[]> { return this.grants.listGrants(owner); }
    updateGrant(id: string, changes: GrantChanges): Promise<boolean> { return this.grants.updateGrant(id, changes); }
    revokeGrant(id: string): Promise<boolean> { return this.grants.revokeGrant(id); }
    publishSite(url: string): Promise<boolean> { return this.grants.publishSite(url); }
    unpublishSite(): Promise<boolean> { return this.grants.unpublishSite(); }

    // Memeplex methods (see memeplex.ts)
    memeplexRequestGrant(name: string, options: MemeplexGrantRequestOptions = {}): Promise<MemeplexGrantRequest> { return this.memeplex.requestGrant(name, options); }
    memeplexPublish(object: MemeplexObjectFields, options: MemeplexPublishOptions = {}): Promise<string> { return this.memeplex.publish(object, options); }
    memeplexEdit(id: string, object: MemeplexObjectFields, options: MemeplexEditOptions = {}): Promise<boolean> { return this.memeplex.edit(id, object, options); }
    memeplexWithdraw(id: string, options: MemeplexWithdrawOptions = {}): Promise<boolean> { return this.memeplex.withdraw(id, options); }
    memeplexHandOver(id: string, grant?: string, options: MemeplexHandOverOptions = {}): Promise<boolean> { return this.memeplex.handOver(id, grant, options); }
    memeplexContinue(id: string, options: MemeplexContinueOptions = {}): Promise<string> { return this.memeplex.continue(id, options); }
    memeplexStatus(id: string): Promise<MemeplexPublication | null> { return this.memeplex.status(id); }

    async changeRegistry(id: string, registry: string): Promise<boolean> {
        if (!registry) {
            throw new InvalidParameterError('registry');
        }

        const did = await this.lookupDID(id);
        const current = await this.resolveDID(did);
        const currentRegistry = current.didDocumentRegistration?.registry;

        if (registry === currentRegistry) {
            return true;
        }

        return this.updateDID(did, {
            didDocumentRegistration: {
                ...current.didDocumentRegistration!,
                registry,
            },
        });
    }

    // Writes one entry to the owned store, or for a version 2 wallet adds
    // the DID to the identity's list.
    async addToOwned(
        did: string,
        owner?: string
    ): Promise<boolean> {
        await this.enqueue(async () => {
            const loaded = await this.loadStoredWalletInTurn();
            const id = await this.fetchIdInfo(owner, loaded);

            if (loaded.version === 3 && this.db.owned) {
                await this.changeOwnedEntries(loaded, [{ identity: id.did, add: [did] }]);
                return;
            }

            await this.mutateInTurn(async (wallet) => {
                const info = await this.fetchIdInfo(owner, wallet);
                const owned = new Set(info.owned);
                owned.add(did);
                info.owned = Array.from(owned);
            });
        });
        return true;
    }

    // Removes one entry from the owned store. For a version 2 wallet the entry
    // a failed migration may have written is removed first, and then the
    // wallet is saved without the DID: a stop between the two leaves the DID
    // listed, so the removal has not taken effect, and one that completed is
    // not undone by the next migration.
    async removeFromOwned(
        did: string,
        owner: string
    ): Promise<boolean> {
        let ownerFound = false;
        await this.enqueue(async () => {
            const loaded = await this.loadStoredWalletInTurn();
            const id = await this.fetchIdInfo(owner, loaded);

            if (loaded.version === 3 && this.db.owned) {
                // As with a list: false when the identity owns nothing.
                const keys = await this.ownedKeysFor(loaded);
                ownerFound = (await this.db.owned.listOwned(ownedPrefix(keys, id.did))).length > 0;
                await this.changeOwnedEntries(loaded, [{ identity: id.did, remove: [did] }]);
                return;
            }

            await this.changeOwnedEntries(loaded, [{ identity: id.did, remove: [did] }]);

            await this.mutateInTurn(async (wallet) => {
                const info = await this.fetchIdInfo(owner, wallet);
                if (!info.owned) {
                    return;
                }
                ownerFound = true;
                info.owned = info.owned.filter(item => item !== did);
            });
        });
        return ownerFound;
    }

    async addToHeld(did: string, identity?: string): Promise<boolean> {
        await this.mutateWallet(async (wallet) => {
            const id = identity ? await this.fetchIdInfo(identity, wallet) : wallet.ids[wallet.current!];
            const held = new Set(id.held);
            held.add(did);
            id.held = Array.from(held);
        });
        return true;
    }

    async removeFromHeld(did: string): Promise<boolean> {
        let changed = false;
        await this.mutateWallet((wallet) => {
            const id = wallet.ids[wallet.current!];
            const held = new Set(id.held);
            if (held.delete(did)) {
                id.held = Array.from(held);
                changed = true;
            }
        });
        return changed;
    }

    async lookupDID(name: string): Promise<string> {
        try {
            if (name.startsWith('did:')) {
                return name;
            }
        }
        catch {
            throw new InvalidDIDError();
        }

        const wallet = await this.loadStoredWallet();

        if (hasName(wallet.aliases, name)) {
            return wallet.aliases![name];
        }

        if (hasName(wallet.ids, name)) {
            return wallet.ids[name].did;
        }

        const remoteDid = await this.resolveRemoteName(name);
        if (remoteDid) {
            return remoteDid;
        }

        throw new UnknownIDError();
    }

    private async resolveRemoteName(name: string): Promise<string | null> {
        if (!isRemoteNameReference(name)) {
            return null;
        }

        const [localName, domain] = name.split('@');

        let url: URL;
        try {
            url = new URL(`https://${domain}/.well-known/names/${encodeURIComponent(localName)}`);
        }
        catch {
            return null;
        }

        if (isPrivateHostname(url.hostname)) {
            return null;
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REMOTE_NAME_LOOKUP_TIMEOUT_MS);

        try {
            const response = await fetchPublicHttps(url.toString(), { signal: controller.signal });

            if (!response.ok) {
                return null;
            }

            const data = await response.json() as { did?: unknown };
            if (typeof data.did !== 'string' || !isValidDID(data.did)) {
                return null;
            }

            return data.did;
        }
        catch {
            return null;
        }
        finally {
            clearTimeout(timeout);
        }
    }

    async resolveDID(
        did: string,
        options?: ResolveDIDOptions
    ): Promise<DidCidDocument> {
        const actualDid = await this.lookupDID(did);
        const docs = await this.gatekeeper.resolveDID(actualDid, options);

        if (docs.didResolutionMetadata?.error) {
            if (docs.didResolutionMetadata.error === 'notFound') {
                throw new InvalidDIDError('unknown');
            }

            if (docs.didResolutionMetadata.error === 'invalidDid') {
                throw new InvalidDIDError('bad format');
            }
        }

        const controller = docs.didDocument?.controller || docs.didDocument?.id;
        const isOwned = await this.idInWallet(controller);

        // Convert versionSequence string to numeric version
        const versionSequence = docs.didDocumentMetadata?.versionSequence;
        const version = versionSequence ? parseInt(versionSequence, 10) : undefined;

        // Augment the DID document metadata with the DID ownership status and numeric version
        docs.didDocumentMetadata = {
            ...docs.didDocumentMetadata,
            version,
            isOwned,
        } as DocumentMetadata & { isOwned?: boolean };

        return docs;
    }

    async idInWallet(did?: string): Promise<boolean> {
        try {
            await this.fetchIdInfo(did);
            return true;
        }
        catch (error) {
            return false;
        }
    }

    async resolveAsset(did: string, options?: ResolveDIDOptions): Promise<any> {
        return this.assetData(await this.resolveDID(did, options));
    }

    private assetData(doc: DidCidDocument): any {
        if (!doc?.didDocument?.controller || !doc?.didDocumentData || doc.didDocumentMetadata?.deactivated) {
            return {};
        }

        return doc.didDocumentData;
    }

    async mergeData(
        did: string,
        data: Record<string, unknown>
    ): Promise<boolean> {
        const doc = await this.resolveDID(did);
        const currentData = doc.didDocumentData as Record<string, unknown> || {};

        const updatedData = { ...currentData, ...data };

        for (const key of Object.keys(updatedData)) {
            if (updatedData[key] === null) delete updatedData[key];
        }

        return this.updateDID(did, { didDocumentData: updatedData });
    }

    async transferAsset(
        id: string,
        controller: string
    ): Promise<boolean> {
        const assetDoc = await this.resolveDID(id);

        if (assetDoc.didDocumentRegistration?.type !== 'asset') {
            throw new InvalidParameterError('id');
        }

        if (assetDoc.didDocument!.controller === controller) {
            return true;
        }

        const agentDoc = await this.resolveDID(controller);

        if (agentDoc.didDocumentRegistration?.type !== 'agent') {
            throw new InvalidParameterError('controller');
        }

        const assetDID = assetDoc.didDocument!.id;
        const prevOwner = assetDoc.didDocument!.controller;

        const updatedDidDocument = {
            ...assetDoc.didDocument!,
            controller: agentDoc.didDocument!.id,
        };

        const ok = await this.updateDID(id, { didDocument: updatedDidDocument });

        if (ok && assetDID && prevOwner) {
            await this.removeFromOwned(assetDID, prevOwner);

            // As in createAsset, an asset with validUntil is not kept in owned.
            if (!assetDoc.didDocumentRegistration?.validUntil) {
                try {
                    await this.addToOwned(assetDID, controller);
                }
                catch (error) {
                    // New controller is not in our wallet
                }
            }
        }

        return ok;
    }

    // The identity's assets, sorted by DID.
    async listAssets(owner?: string): Promise<string[]> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(owner, wallet);
        return this.ownedAssets(wallet, id);
    }

    // What any short text a wallet keeps has to be: something, no longer than
    // a name may be, and printable.
    private validateText(text: string, label: string): string {
        if (typeof text !== 'string' || !text.trim()) {
            throw new InvalidParameterError(`${label} must be a non-empty string`);
        }

        text = text.trim(); // Remove leading/trailing whitespace

        if (text.length > this.maxAliasLength) {
            throw new InvalidParameterError(`${label} too long`);
        }

        if (/[^\P{Cc}]/u.test(text)) {
            throw new InvalidParameterError(`${label} contains unprintable characters`);
        }

        return text;
    }

    // What a vault's item may be called. It is the last thing in the path of
    // a request for it, so it may hold a slash, as a login named for the
    // address of its service does. A name of only dots is taken out of a path
    // when it is read, and cannot be asked for.
    private validateItemName(name: string, label: string = 'name'): string {
        name = this.validateText(name, label);

        if (name === '.' || name === '..') {
            throw new InvalidParameterError(`${label} cannot be only dots`);
        }

        return name;
    }

    // The name of an identity, or an alias. It is given in the path of a
    // request with an action after it, as in `/did/<name>/check`, so a slash
    // in it cannot be told from the start of the action: the Python service
    // reads `Alice/check` as a check of `Alice`. A new name may hold none; one
    // a wallet already has is found as before.
    validateAlias(
        alias: string,
        wallet?: WalletFile,
        label: string = 'name'
    ) {
        alias = this.validateItemName(alias, label);

        if (alias.includes('/')) {
            throw new InvalidParameterError(`${label} contains a slash`);
        }

        const alreadyUsedError = `${label} already used`;

        if (wallet && hasName(wallet.aliases, alias)) {
            throw new InvalidParameterError(alreadyUsedError);
        }

        if (wallet && hasName(wallet.ids, alias)) {
            throw new InvalidParameterError(alreadyUsedError);
        }

        return alias;
    }

    async createId(
        name: string,
        options: { registry?: string } = {}
    ): Promise<string> {
        let did = '';
        await this.mutateWallet(async (wallet) => {
            const account = wallet.counter;
            const index = 0;
            const signed = await this.createIdOperation(name, account, options);

            did = await this.gatekeeper.createDID(signed);

            setName(wallet.ids, name, { did, account, index });
            wallet.counter += 1;
            wallet.current = name;
        });

        return did;
    }

    async createIdOperation(
        name: string,
        account: number = 0,
        options: { registry?: string } = {}
    ): Promise<Operation> {
        const { registry = this.defaultRegistry } = options;
        const wallet = await this.loadStoredWallet();

        name = this.validateAlias(name, wallet);

        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        const path = `m/44'/0'/${account}'/0/0`;
        const didkey = hdkey.derive(path);
        const keypair = this.cipher.generateJwk(didkey.privateKey!);

        const block = await this.gatekeeper.getBlock(registry);
        const blockid = block?.hash;

        const operation: Operation = {
            type: 'create',
            created: new Date().toISOString(),
            blockid,
            registration: {
                version: 1,
                type: 'agent',
                registry
            },
            publicJwk: keypair.publicJwk,
        };

        return {
            ...operation,
            proof: this.operationProof(operation, { verificationMethod: '#key-1', keypair }),
        };
    }

    // The wallet is saved without the identity first, and its entries are
    // removed afterwards. A stop between the two leaves entries under a prefix
    // that matches no identity, which the next load removes.
    async removeId(name: string): Promise<boolean> {
        await this.enqueue(async () => {
            let removed: string | undefined;
            await this.mutateInTurn((wallet) => {
                if (!hasName(wallet.ids, name)) {
                    throw new UnknownIDError();
                }
                // Its proofs are the funds themselves, and its journal the only
                // record of paid quotes and outstanding tokens.
                if (hasCashuState(wallet.ids[name])) {
                    throw new CashuStateError(`${name} holds ecash or open Cashu operations`);
                }
                if (hasLightningKeys(wallet.ids[name])) {
                    throw new LightningStateError(`${name} holds Lightning keys; remove its Lightning wallet first`);
                }
                removed = wallet.ids[name].did;
                delete wallet.ids[name];
                if (wallet.current === name) {
                    wallet.current = Object.keys(wallet.ids)[0] || '';
                }
            });

            const store = this.db.owned;
            if (removed && store) {
                const keys = await this.ownedKeysFor(await this.loadStoredWalletInTurn());
                await store.removeOwnedPrefix(ownedPrefix(keys, removed));
            }
        });
        return true;
    }

    async renameId(
        id: string,
        name: string
    ): Promise<boolean> {
        await this.mutateWallet((wallet) => {
            name = this.validateAlias(name);

            if (!hasName(wallet.ids, id)) {
                throw new UnknownIDError();
            }
            if (hasName(wallet.ids, name)) {
                throw new InvalidParameterError('name already used');
            }

            setName(wallet.ids, name, wallet.ids[id]);
            delete wallet.ids[id];

            if (wallet.current && wallet.current === id) {
                wallet.current = name;
            }
        });
        return true;
    }

    async backupId(id?: string): Promise<boolean> {
        // Backs up current ID if id is not provided
        const wallet = await this.loadStoredWallet();
        const name = id || wallet.current;
        if (!name) {
            throw new InvalidParameterError('no current ID');
        }
        const idInfo = await this.fetchIdInfo(name, wallet);
        const keypair = await this.hdKeyPair();
        // fetchIdInfo returns the cached IDInfo, so `owned` is left out of a copy.
        const data = idForBackup(name, idInfo);
        const msg = JSON.stringify(data);
        const backup = this.cipher.encryptMessage(keypair.publicJwk, msg);
        const doc = await this.resolveDID(idInfo.did);
        const registry = doc.didDocumentRegistration?.registry;
        if (!registry) {
            throw new InvalidParameterError('no registry found for agent DID');
        }

        const size = backupOperationSize(backup, idInfo.did, registry, 'x'.repeat(64));
        if (size > BACKUP_LIMIT) {
            throw new KeymasterError(`Backup of ${name} is ${size} bytes, over the ${BACKUP_LIMIT}-byte limit; its largest field is ${largestIdField(data.id)}`);
        }

        const backupStoreDid = await this.createAsset({ [BACKUP_FIELD]: backup }, { registry, controller: name });

        if (doc.didDocumentData) {
            const currentData = doc.didDocumentData as { backupStore?: string };
            const updatedData = { ...currentData, backupStore: backupStoreDid };
            return this.updateDID(name, { didDocumentData: updatedData });
        }
        return false;
    }

    async recoverId(did: string): Promise<string> {
        let name: string;
        let restored: string;
        let targets: OwnedTarget[];
        let wasComplete = false;

        try {
            const keypair = await this.hdKeyPair();

            const doc = await this.resolveDID(did);
            const docData = doc.didDocumentData as { backupStore?: string };
            if (!docData.backupStore) {
                throw new InvalidDIDError('didDocumentData missing backupStore');
            }

            const found = backupIn(await this.resolveAsset(docData.backupStore));
            if (!found) {
                throw new InvalidDIDError('backup not found in backupStore');
            }

            const backup = this.cipher.decryptMessage(keypair.privateJwk, found.payload, keypair.publicJwk);
            const data = JSON.parse(backup) as { name: string; id: IDInfo };
            name = data.name;
            restored = data.id.did;

            await this.enqueue(async () => {
                const before = await this.loadStoredWalletInTurn();
                const inStore = before.version === 3 && !!this.db.owned;
                let started: OwnedStart;

                await this.mutateInTurn(async (wallet) => {
                    if (hasName(wallet.ids, data.name)) {
                        throw new KeymasterError(`${data.name} already exists in wallet`);
                    }
                    const previous: WalletFile = JSON.parse(JSON.stringify(wallet));
                    setName(wallet.ids, data.name, data.id);
                    wallet.current = data.name;
                    wallet.counter += 1;
                    started = await this.startOwnedRebuild(wallet, [data.id], previous, inStore ? before : undefined);
                });

                targets = started!.targets;
                wasComplete = started!.wasComplete;
                await this.writeRestoredEntries(started!.entries);
            });
        } catch (error: any) {
            if (error instanceof ArchonError) {
                throw error;
            } else {
                throw new InvalidDIDError();
            }
        }

        // The identity is restored. Rebuilding `owned` records what it could
        // not read in `ownedIncomplete` instead of failing the recovery.
        await this.finishOwnedRebuild(targets!, wasComplete);
        await this.catchUpKeyIndexes([restored!]);
        return name;
    }

    async rotateKeys(): Promise<boolean> {
        let ok = false;

        await this.mutateWallet(async (wallet) => {
            const id = wallet.ids[wallet.current!];
            const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
            const doc = await this.resolveDID(id.did);

            // The next key after the one the document names, which can be past
            // the stored index in a wallet restored from an older backup.
            // A key the wallet cannot find may be past the search, and the
            // next index could then be one already published.
            let current = id.index;
            let found: { index: number } | null | undefined;
            try {
                found = this.findKey(hdkey, id, this.getPublicKeyJwk(doc));
            }
            catch {
                // A document without a usable key keeps the stored index.
            }
            if (found === null) {
                throw new KeymasterError('Cannot rotate keys: the wallet cannot derive the current key');
            }
            if (found) {
                current = Math.max(current, found.index);
            }
            const nextIndex = current + 1;
            const path = `m/44'/0'/${id.account}'/0/${nextIndex}`;
            const didkey = hdkey.derive(path);
            const keypair = this.cipher.generateJwk(didkey.privateKey!);

            if (!doc.didDocumentMetadata?.confirmed) {
                throw new KeymasterError('Cannot rotate keys');
            }
            if (!doc.didDocument?.verificationMethod) {
                throw new KeymasterError('DID Document missing verificationMethod');
            }

            const rotated = doc.didDocument.verificationMethod[0];
            const rotatedTarget = rotated.id && this.absoluteKeyId(rotated.id, id.did);
            const rotatedId = `#key-${nextIndex + 1}`;
            const vmethod = { ...rotated, id: rotatedId, publicKeyJwk: keypair.publicJwk };

            // Replace the rotated key in place and leave every other method
            // alone: other keys are published beside the identity one,
            // publishDidComm's `#key-agreement-1` among them, and every
            // relationship that names the rotated key has to name the new one.
            const isRotated = (ref: string | undefined) =>
                !!ref && !!rotatedTarget && this.absoluteKeyId(ref, id.did) === rotatedTarget;

            const retitle = (refs: string[] | undefined) =>
                (refs || []).map(ref => isRotated(ref) ? rotatedId : ref);

            const updatedDidDocument = {
                ...doc.didDocument,
                verificationMethod: doc.didDocument.verificationMethod.map(
                    vm => isRotated(vm.id) ? vmethod : vm),
                ...(doc.didDocument.authentication !== undefined && {
                    authentication: retitle(doc.didDocument.authentication),
                }),
                ...(doc.didDocument.assertionMethod !== undefined && {
                    assertionMethod: retitle(doc.didDocument.assertionMethod),
                }),
                ...(doc.didDocument.capabilityInvocation !== undefined && {
                    capabilityInvocation: retitle(doc.didDocument.capabilityInvocation),
                }),
            };

            ok = await this.updateDID(id.did, { didDocument: updatedDidDocument });
            if (!ok) {
                throw new KeymasterError('Cannot rotate keys');
            }

            id.index = nextIndex; // persist in same mutation
        });

        return ok;
    }

    async listAliases(
        options: {
            includeIDs?: boolean
        } = {}
    ): Promise<Record<string, string>> {
        const { includeIDs = false } = options;
        const wallet = await this.loadStoredWallet();
        const aliases = { ...(wallet.aliases || {}) };

        if (includeIDs) {
            for (const [name, id] of Object.entries(wallet.ids || {})) {
                setName(aliases, name, id.did);
            }
        }

        return aliases;
    }

    // Address methods (see addresses.ts)
    listAddresses(): Promise<Record<string, AddressInfo>> { return this.addresses.listAddresses(); }
    getAddress(domain: string): Promise<ResolvedAddressInfo | null> { return this.addresses.getAddress(domain); }
    importAddress(domain: string): Promise<Record<string, AddressInfo>> { return this.addresses.importAddress(domain); }
    checkAddress(address: string): Promise<AddressCheckResult> { return this.addresses.checkAddress(address); }
    addAddress(address: string): Promise<boolean> { return this.addresses.addAddress(address); }
    removeAddress(address: string): Promise<boolean> { return this.addresses.removeAddress(address); }
    publishAddress(address?: string, name?: string): Promise<boolean> { return this.addresses.publishAddress(address, name); }
    unpublishAddress(name?: string): Promise<boolean> { return this.addresses.unpublishAddress(name); }

    // Ed25519 assertion keys, on their own SLIP-0010 branch. The account index
    // is the identity, and the level below it separates key types: 1' key
    // agreement, 2' assertion. Signing keys stay on the BIP32 secp256k1 tree at
    // change=0, where their index is the rotation counter.
    async fetchAssertionKeyPair(name?: string): Promise<Ed25519JwkPair> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(name, wallet);
        const seed = await this.getSeedFromCacheOrMnemonic(wallet);
        return this.cipher.deriveEd25519Jwk(seed, `m/44'/0'/${id.account}'/2'/0'`);
    }

    // Published as a Multikey rather than a JsonWebKey2020: eddsa-jcs-2022
    // requires the verification method to carry publicKeyMultibase, and a
    // strict verifier refuses the JWK form the DIDComm key uses.
    async publishAssertionKey(name?: string): Promise<boolean> {
        const id = await this.fetchIdInfo(name);
        const did = id.did;
        const keypair = await this.fetchAssertionKeyPair(name);
        const doc = await this.resolveDID(did);
        const didDocument = { ...doc.didDocument! };

        const vmId = `${did}#key-assertion-1`;
        // Compared as DID URLs, not strings: a document may already carry this
        // method relatively, and `#key-assertion-1` names the same key as the
        // absolute form. Filtering on the raw string would keep it and append a
        // duplicate beside it.
        const isAssertionKey = (ref: string | undefined) =>
            !!ref && this.absoluteKeyId(ref, did) === vmId;

        const verificationMethod = (didDocument.verificationMethod || []).filter(vm => !isAssertionKey(vm.id));
        verificationMethod.push({
            id: vmId,
            controller: did,
            type: 'Multikey',
            publicKeyMultibase: ed25519PublicKeyToMultikey(base64url.baseDecode(keypair.publicJwk.x)),
        });
        didDocument.verificationMethod = verificationMethod;

        // Both relationships: assertionMethod for the credentials this identity
        // issues, authentication for the presentations it holds. A presentation
        // signed under authentication by a key listed only for assertionMethod
        // is one a conforming verifier rejects, so publishing for one and not
        // the other would leave presentations Archon-only.
        //
        // Added to each, not substituted for it: #key-1 is already there and
        // still signs everything Archon verifies itself. Nothing widens as a
        // result -- both gatekeeper ports authorize an operation against
        // verificationMethod[0] and never read these arrays.
        for (const relationship of ['assertionMethod', 'authentication'] as const) {
            const refs = (didDocument[relationship] || []).filter(ref => !isAssertionKey(ref));
            refs.push(vmId);
            didDocument[relationship] = refs;
        }

        const context = didDocument['@context'] || [];
        if (!context.includes(MULTIKEY_CONTEXT)) {
            didDocument['@context'] = [...context, MULTIKEY_CONTEXT];
        }

        return this.updateDID(did, { didDocument });
    }

    async unpublishAssertionKey(name?: string): Promise<boolean> {
        const id = await this.fetchIdInfo(name);
        const did = id.did;
        const doc = await this.resolveDID(did);
        const didDocument = { ...doc.didDocument! };

        const vmId = `${did}#key-assertion-1`;
        const isAssertionKey = (ref: string | undefined) =>
            !!ref && this.absoluteKeyId(ref, did) === vmId;

        const verificationMethod = (didDocument.verificationMethod || []).filter(vm => !isAssertionKey(vm.id));

        if (verificationMethod.length > 0) {
            didDocument.verificationMethod = verificationMethod;
        }
        else {
            delete didDocument.verificationMethod;
        }

        // Only this fragment leaves: unlike keyAgreement, both of these hold the
        // identity key too and deleting either wholesale would unpublish that.
        for (const relationship of ['assertionMethod', 'authentication'] as const) {
            const refs = (didDocument[relationship] || []).filter(ref => !isAssertionKey(ref));

            if (refs.length > 0) {
                didDocument[relationship] = refs;
            }
            else {
                delete didDocument[relationship];
            }
        }

        // Only once nothing needs it: another Multikey may remain, and dropping
        // the context would leave its terms undefined.
        if (!verificationMethod.some(vm => vm.type === 'Multikey')) {
            const context = (didDocument['@context'] || []).filter(entry => entry !== MULTIKEY_CONTEXT);

            if (context.length > 0) {
                didDocument['@context'] = context;
            }
            else {
                // Assigning only when something survives leaves the original
                // array in place, multikey entry and all.
                delete didDocument['@context'];
            }
        }

        return this.updateDID(did, { didDocument });
    }

    // DIDComm methods (see didcomm.ts)
    fetchDidCommKeyPair(name?: string): Promise<OkpJwkPair> { return this.didcomm.fetchDidCommKeyPair(name); }
    publishDidComm(endpoint?: string, name?: string, routingKeys?: string[]): Promise<boolean> { return this.didcomm.publishDidComm(endpoint, name, routingKeys); }
    unpublishDidComm(name?: string): Promise<boolean> { return this.didcomm.unpublishDidComm(name); }
    packDidComm(message: Record<string, unknown>, to: string | string[], options: { sign?: boolean; anoncrypt?: boolean; encryption?: DidCommEnc; name?: string } = {}): Promise<string> { return this.didcomm.packDidComm(message, to, options); }
    unpackDidComm(packed: string, options: { name?: string } = {}): Promise<DidCommUnpackResult> { return this.didcomm.unpackDidComm(packed, options); }
    sendDidComm(message: Record<string, unknown>, to: string | string[], options: { sign?: boolean; anoncrypt?: boolean; encryption?: DidCommEnc; name?: string } = {}): Promise<string[]> { return this.didcomm.sendDidComm(message, to, options); }
    receiveDidComm(options: { name?: string; endpoint?: string; ack?: boolean } = {}): Promise<DidCommReceivedMessage[]> { return this.didcomm.receiveDidComm(options); }
    ackDidComm(ids: string[], options: { name?: string; endpoint?: string } = {}): Promise<number> { return this.didcomm.ackDidComm(ids, options); }
    mediateDidComm(options: { name?: string; endpoint?: string } = {}): Promise<{ relayed: number; skipped: number }> { return this.didcomm.mediateDidComm(options); }

    // A verification method is referenced sometimes relatively (`#key-1`, which
    // the gatekeeper writes) and sometimes absolutely (`did:cid:...#key-1`,
    // which publishDidComm writes). Both forms resolve against the document's
    // own DID, so comparing whole DID URLs keeps a method controlled by another
    // DID -- `did:other:123#key-1` -- from matching the local `#key-1`.
    private absoluteKeyId(ref: string, did: string): string {
        return ref.startsWith('#') ? `${did}${ref}` : ref;
    }

    private findVerificationMethod(doc: DidCidDocument, kid: string) {
        const did = doc.didDocument?.id;

        if (!did) {
            return undefined;
        }

        const target = this.absoluteKeyId(kid, did);
        return (doc.didDocument?.verificationMethod || []).find(
            vm => vm.id && this.absoluteKeyId(vm.id, did) === target);
    }

    // Fetch the node's capability manifest. Returns null when the node exposes no
    // manifest (older node, or the node URL is a bare gatekeeper) or the read fails —
    // callers then proceed lazily so we never regress against existing nodes. Public
    // so clients (wallet UIs) can gate optional-feature surfaces on the same signal
    // the gated operations use; null means "unknown", which callers treat as allowed.
    // A manifest or a 404 is memoized; a failed read is not, so the next call retries.
    async getNodeCapabilities(): Promise<NodeCapabilities | null> {
        if (this._nodeCapabilities !== undefined) {
            return this._nodeCapabilities;
        }
        const nodeUrl = (this.gatekeeper as { url?: string }).url?.replace(/\/+$/, '');
        if (!nodeUrl) {
            this._nodeCapabilities = null;
            return null;
        }
        // Timeout so a slow/black-hole node fails fast to "unknown" (permissive)
        // rather than stalling every gated op on this extra preflight. Use
        // AbortController + setTimeout (not AbortSignal.timeout, which is missing in
        // some browser/WebView runtimes this package targets) and clear the timer so
        // it never keeps the event loop alive.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
            const response = await fetch(`${nodeUrl}/api/v1/capabilities`, {
                signal: controller.signal,
            });
            if (response.ok) {
                this._nodeCapabilities = await response.json();
            }
            else if (response.status === 404) {
                this._nodeCapabilities = null;
            }
        }
        catch {
            // Unknown for now; leave unmemoized so a later call retries.
        }
        finally {
            clearTimeout(timer);
        }
        return this._nodeCapabilities ?? null;
    }

    // Throw a clear error when the node explicitly does not offer a capability.
    // Unknown (no manifest) is permissive — the operation proceeds and fails later
    // with a transport error if the service really is absent.
    private async requireNodeCapability(capability: string, humanName: string): Promise<void> {
        const caps = await this.getNodeCapabilities();
        if (caps && caps[capability] === false) {
            throw new KeymasterError(`this node does not offer ${humanName}`);
        }
    }

    async addAlias(
        alias: string,
        did: string
    ): Promise<boolean> {
        await this.mutateWallet((wallet) => {
            if (!wallet.aliases) {
                wallet.aliases = {};
            }
            alias = this.validateAlias(alias, wallet, 'alias');
            setName(wallet.aliases, alias, did);
        });
        return true;
    }

    async getAlias(alias: string): Promise<string | null> {
        const wallet = await this.loadStoredWallet();

        if (hasName(wallet.aliases, alias)) {
            return wallet.aliases![alias];
        }

        return null;
    }

    async removeAlias(alias: string): Promise<boolean> {
        await this.mutateWallet((wallet) => {
            if (!wallet.aliases || !hasName(wallet.aliases, alias)) {
                return;
            }
            delete wallet.aliases[alias];
        });
        return true;
    }

    // Nostr methods (see nostr.ts)
    addNostr(name?: string): Promise<NostrKeys> { return this.nostr.addNostr(name); }
    importNostr(nsec: string, name?: string): Promise<NostrKeys> { return this.nostr.importNostr(nsec, name); }
    removeNostr(name?: string): Promise<boolean> { return this.nostr.removeNostr(name); }
    exportNsec(name?: string): Promise<string> { return this.nostr.exportNsec(name); }
    nip44Encrypt(peer: string, plaintext: string, name?: string): Promise<string> { return this.nostr.nip44Encrypt(peer, plaintext, name); }
    nip44Decrypt(peer: string, ciphertext: string, name?: string): Promise<string> { return this.nostr.nip44Decrypt(peer, ciphertext, name); }
    signNostrEvent(event: NostrEvent): Promise<NostrEvent> { return this.nostr.signNostrEvent(event); }

    // Cashu methods (see cashu.ts)
    private compressedKeyHex(publicJwk: EcdsaJwkPublic): string {
        return Buffer.from(this.cipher.convertJwkToCompressedBytes(publicJwk)).toString('hex');
    }

    // Every retained derivation, unlike fetchKeyPair, which finds only the key the
    // DID document names now: a token may be locked to a key since rotated away.
    private async findPrivateKey(publicKeys: string[], name?: string): Promise<string | undefined> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(name, wallet);
        const hdkey = await this.getHDKeyFromCacheOrMnemonic(wallet);
        // NUT-11 and BIP-340 work on the x-coordinate, so either parity prefix names
        // the same key.
        const xOnly = (key: string) => key.toLowerCase().slice(-64);
        const wanted = new Set(publicKeys.map(xOnly));
        for (const i of keyIndexes(id.index, this.keysAhead.get(id.did))) {
            const didkey = hdkey.derive(`m/44'/0'/${id.account}'/0/${i}`);
            if (wanted.has(xOnly(Buffer.from(didkey.publicKey!).toString('hex')))) {
                return Buffer.from(didkey.privateKey!).toString('hex');
            }
        }
        return undefined;
    }


    addCashu(name?: string) { return this.cashu.addCashu(name); }
    removeCashu(force?: boolean, name?: string) { return this.cashu.removeCashu(force, name); }
    addCashuMint(url: string, name?: string) { return this.cashu.addCashuMint(url, name); }
    removeCashuMint(url: string, force?: boolean, name?: string) { return this.cashu.removeCashuMint(url, force, name); }
    listCashuMints(name?: string) { return this.cashu.listCashuMints(name); }
    getCashuBalance(mint?: string, name?: string) { return this.cashu.getCashuBalance(mint, name); }
    createCashuMintQuote(amount: number, mint?: string, name?: string) { return this.cashu.createCashuMintQuote(amount, mint, name); }
    claimCashuMintQuote(quoteId: string, mint?: string, name?: string) { return this.cashu.claimCashuMintQuote(quoteId, mint, name); }
    listCashuQuotes(mint?: string, name?: string) { return this.cashu.listCashuQuotes(mint, name); }
    meltCashu(bolt11: string, mint?: string, name?: string) { return this.cashu.meltCashu(bolt11, mint, name); }
    sendCashu(amount: number, mint?: string, name?: string) { return this.cashu.sendCashu(amount, mint, name); }
    receiveCashu(token: string, name?: string) { return this.cashu.receiveCashu(token, name); }
    checkCashu(mint?: string, name?: string) { return this.cashu.checkCashu(mint, name); }
    restoreCashu(mint?: string, name?: string) { return this.cashu.restoreCashu(mint, name); }
    listCashuSends(mint?: string, name?: string) { return this.cashu.listCashuSends(mint, name); }
    reclaimCashu(operationId: string, name?: string) { return this.cashu.reclaimCashu(operationId, name); }
    sendCashuTo(recipient: string, amount: number, options?: CashuSendToOptions) { return this.cashu.sendCashuTo(recipient, amount, options); }
    decodeCashuRequest(request: string, name?: string) { return this.cashu.decodeCashuRequest(request, name); }
    payCashuRequest(request: string, options?: CashuPayRequestOptions) { return this.cashu.payCashuRequest(request, options); }
    listCashuMessages(name?: string) { return this.cashu.listCashuMessages(name); }
    receiveCashuMessages(name?: string) { return this.cashu.receiveCashuMessages(name); }

    // Lightning methods (see lightning.ts)
    addLightning(name?: string): Promise<LightningConfig> { return this.lightning.addLightning(name); }
    removeLightning(name?: string, force = false): Promise<boolean> { return this.lightning.removeLightning(name, force); }
    getLightningBalance(name?: string): Promise<LightningBalance> { return this.lightning.getLightningBalance(name); }
    createLightningInvoice(amount: number, memo: string = '', name?: string): Promise<LightningInvoice> { return this.lightning.createLightningInvoice(amount, memo, name); }
    payLightningInvoice(bolt11: string, name?: string): Promise<LightningPayment> { return this.lightning.payLightningInvoice(bolt11, name); }
    checkLightningPayment(paymentHash: string, name?: string): Promise<LightningPaymentStatus> { return this.lightning.checkLightningPayment(paymentHash, name); }
    decodeLightningInvoice(bolt11: string): Promise<DecodedLightningInvoice> { return this.lightning.decodeLightningInvoice(bolt11); }
    publishLightning(name?: string): Promise<boolean> { return this.lightning.publishLightning(name); }
    unpublishLightning(name?: string): Promise<boolean> { return this.lightning.unpublishLightning(name); }
    zapLightning(id: string, amount: number, memo?: string, name?: string): Promise<LightningPayment> { return this.lightning.zapLightning(id, amount, memo, name); }
    getLightningPayments(name?: string): Promise<LightningPaymentRecord[]> { return this.lightning.getLightningPayments(name); }

    async testAgent(id: string): Promise<boolean> {
        const doc = await this.resolveDID(id);
        return doc.didDocumentRegistration?.type === 'agent';
    }

    // An identity named in the options of a method that otherwise acts as the
    // current identity. A service that shares a Keymaster names its own,
    // because every caller of the wallet shares the current identity.
    private namedIdentity(identity: unknown, field = 'identity'): string | undefined {
        if (identity !== undefined && (typeof identity !== 'string' || identity === '')) {
            throw new InvalidParameterError(field);
        }

        return identity;
    }

    async bindCredential(
        subjectId: string,
        options: BindCredentialOptions = {}
    ): Promise<VerifiableCredential> {
        let { schema, validFrom, validUntil, claims } = options;
        const identity = this.namedIdentity(options.identity);

        if (!validFrom) {
            validFrom = new Date().toISOString();
        }

        const id = await this.fetchIdInfo(identity);

        let subjectURI: string;
        try {
            subjectURI = await this.lookupDID(subjectId);
        } catch {
            subjectURI = subjectId;
        }

        const vc: VerifiableCredential = {
            "@context": [
                "https://www.w3.org/ns/credentials/v2",
                "https://www.w3.org/ns/credentials/examples/v2"
            ],
            type: ["VerifiableCredential"],
            issuer: id.did,
            validFrom,
            validUntil,
            credentialSubject: {
                id: subjectURI,
            },
        };

        // If schema provided, add credentialSchema and generate claims from schema
        if (schema) {
            const schemaDID = await this.lookupDID(schema);
            const schemaDoc = await this.getSchema(schemaDID) as { $credentialContext?: string[]; $credentialType?: string[]; properties?: Record<string, unknown> } | null;

            if (!claims && schemaDoc) {
                claims = this.generateSchema(schemaDoc);
            }

            // If schema has $credentialContext, use it for the credential context
            if (schemaDoc?.$credentialContext?.length) {
                vc["@context"] = schemaDoc.$credentialContext;
            }

            // If schema has $credentialType, use it for the credential type
            if (schemaDoc?.$credentialType?.length) {
                vc.type = schemaDoc.$credentialType;
            }

            vc.credentialSchema = {
                id: schemaDID,
                type: "JsonSchema",
            };
        }

        if (claims && Object.keys(claims).length) {
            vc.credentialSubject = {
                id: subjectURI,
                ...claims,
            };
        }

        return vc;
    }

    async issueCredential(
        credential: Partial<VerifiableCredential>,
        options: IssueCredentialsOptions = {}
    ): Promise<string> {
        const controller = this.namedIdentity(options.controller, 'controller');
        const id = await this.fetchIdInfo(controller);

        if (options.schema && options.subject) {
            credential = await this.bindCredential(options.subject, { schema: options.schema, claims: options.claims, ...options, identity: controller });
        }

        if (credential.issuer !== id.did) {
            throw new InvalidParameterError('credential.issuer');
        }

        const signed = await this.addProof(credential, controller);
        const subjectId = credential.credentialSubject!.id;

        const did = this.isManagedDID(subjectId)
            ? await this.encryptJSON(signed, subjectId, { ...options, includeHash: true })
            : await this.encryptJSON(signed, id.did, { ...options, includeHash: true, encryptForSender: false });

        // Bind the credential to the asset holding it, under the issuer's own
        // signature. Without this a credential says nothing about where it
        // lives, so a holder can copy a revoked one -- genuinely issued,
        // correctly signed, and still verifying -- under a fresh asset DID and
        // present it as current. Signature, issuer and subject all check out,
        // because the credential is authentic; only the pointer lies, and the
        // pointer was the one part nobody signed (#108).
        //
        // Two steps rather than one because the DID is the CID of the operation
        // that creates the asset, so it cannot be known before the asset
        // exists. That is only true of the create operation: updateDID appends
        // to the same chain and leaves the identifier alone, so re-signing the
        // credential with its own DID does not move it.
        //
        // `id` is a standard optional property of a W3C Verifiable Credential,
        // so a verifier that knows nothing about Archon still reads it as the
        // credential's identifier.
        await this.updateCredential(did, { ...credential, id: did } as VerifiableCredential, { identity: controller });

        return did;
    }

    async sendCredential(
        did: string,
        options: CreateAssetOptions = {}
    ): Promise<string | null> {
        const vc = await this.getCredential(did);

        if (!vc) {
            return null;
        }

        const subjectId = vc.credentialSubject!.id;

        if (!this.isManagedDID(subjectId)) {
            return null;
        }

        const registry = this.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // Default to 7 days

        const message: NoticeMessage = {
            to: [subjectId],
            dids: [did],
        };

        return this.createNotice(message, { registry, validUntil, ...options });
    }

    // Deliver an issued credential over DIDComm, which is the only way to reach a
    // subject whose DID is not a did:cid. sendCredential cannot: it posts a Notice
    // carrying the credential DID, and a foreign holder can neither resolve that
    // DID nor decrypt what it points at -- issueCredential encrypts to the ISSUER
    // when the subject is not managed. So this carries the credential itself.
    //
    // The attachment is the signed VC exactly as issued, and it names its own
    // asset DID: issueCredential embeds `id` before signing, so the identifier is
    // covered by the proof rather than added after it (#108). `credential_did`
    // stays in the body, which is where the protocol expects the hint and what an
    // Archon holder reads to acceptCredential. The recipient verifies `proof` by
    // resolving the issuer's did:cid, which any Universal Resolver carrying the
    // did:cid driver can do; an Archon holder reads the body to acceptCredential.
    async sendCredentialDidComm(
        did: string,
        to: string | string[],
        options: { name?: string; comment?: string; anoncrypt?: boolean } = {}
    ): Promise<string[]> {
        const credentialDid = await this.lookupDID(did);
        const vc = await this.getCredential(credentialDid);

        if (!vc) {
            throw new InvalidParameterError('did');
        }

        const message = issueCredentialMessage(vc, {
            credentialDid,
            ...(options.comment ? { comment: options.comment } : {}),
        });

        return this.sendDidComm(message as unknown as Record<string, unknown>, to, {
            name: options.name,
            anoncrypt: options.anoncrypt,
        });
    }

    // Accept a credential that arrived over DIDComm. The body names the
    // credential's DID; everything else about acceptance -- resolving,
    // decrypting, checking the subject -- is the existing path.
    async acceptCredentialDidComm(message: Record<string, unknown>): Promise<boolean> {
        const body = message?.body as { credential_did?: unknown } | undefined;
        const credentialDid = body?.credential_did;

        if (typeof credentialDid !== 'string' || !this.isManagedDID(credentialDid)) {
            // A credential from a foreign issuer has no did:cid to resolve, so
            // there is nothing for this wallet to hold. Callers should show it
            // rather than pretend it was accepted.
            return false;
        }

        // A sender could attach one credential and name another in the body.
        // Both would have to be genuinely issued to this holder for
        // acceptCredential to take them, so this is not forgery -- but storing
        // something other than what the user was shown is still wrong.
        //
        // The credential now names its own asset under the issuer's signature
        // (#108), so `attached.id` would disagree with `credentialDid` on a
        // mismatch. Comparing the full content still catches strictly more:
        // it also rejects an attachment that names the right DID but differs
        // from what that DID actually holds.
        const attached = attachedJson(message as DidCommPlaintext);
        const resolved = await this.getCredential(credentialDid);

        if (!resolved || this.cipher.hashJSON(resolved) !== this.cipher.hashJSON(attached)) {
            return false;
        }

        return this.acceptCredential(credentialDid);
    }

    private isManagedDID(value: string): boolean {
        return value.startsWith('did:cid:');
    }

    private isVerifiableCredential(obj: unknown): obj is VerifiableCredential {
        if (typeof obj !== 'object' || !obj) {
            return false;
        }

        const vc = obj as Partial<VerifiableCredential>;

        return !(!Array.isArray(vc["@context"]) || !Array.isArray(vc.type) || !vc.issuer || !vc.credentialSubject);
    }

    async updateCredential(
        did: string,
        credential: VerifiableCredential,
        options: IdentityOptions = {}
    ): Promise<boolean> {
        const identity = this.namedIdentity(options.identity);
        did = await this.lookupDID(did);
        const originalVC = await this.decryptJSON(did, identity);

        if (!this.isVerifiableCredential(originalVC)) {
            throw new InvalidParameterError("did is not a credential");
        }

        if (!credential ||
            !credential.credentialSubject ||
            !credential.credentialSubject.id) {
            throw new InvalidParameterError('credential');
        }

        delete credential.proof;
        const signed = await this.addProof(credential, identity);
        const msg = JSON.stringify(signed);

        const senderKeypair = await this.fetchKeyPair(identity);
        if (!senderKeypair) {
            throw new KeymasterError('No valid sender keypair');
        }

        const holder = credential.credentialSubject.id;
        const msgHash = this.cipher.hashMessage(msg);
        let encrypted: EncryptedMessage;

        if (this.isManagedDID(holder)) {
            const holderDoc = await this.resolveDID(holder, { confirm: true });
            const receivePublicJwk = this.getPublicKeyJwk(holderDoc);
            encrypted = {
                cipher_hash: msgHash,
                cipher_sender: this.cipher.encryptMessage(senderKeypair.publicJwk, msg),
                cipher_receiver: this.cipher.encryptMessage(receivePublicJwk, msg),
            };
        } else {
            encrypted = {
                cipher_hash: msgHash,
                cipher_sender: null,
                cipher_receiver: this.cipher.encryptMessage(senderKeypair.publicJwk, msg),
            };
        }

        return this.updateDID(did, { didDocumentData: { encrypted } });
    }

    async revokeCredential(credential: string): Promise<boolean> {
        const did = await this.lookupDID(credential);
        return this.revokeDID(did);
    }

    async listIssued(issuer?: string): Promise<string[]> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(issuer, wallet);
        const issued = [];

        for (const did of await this.ownedAssets(wallet, id)) {
            try {
                const credential = await this.decryptJSON(did);

                if (this.isVerifiableCredential(credential) &&
                    credential.issuer === id.did) {
                    issued.push(did);
                }
            }
            catch (error) { }
        }

        return issued;
    }

    async acceptCredential(did: string, identity?: string): Promise<boolean> {
        try {
            const id = await this.fetchIdInfo(identity);
            const credential = await this.lookupDID(did);
            const vc = await this.decryptJSON(credential, identity);

            if (this.isVerifiableCredential(vc) &&
                vc.credentialSubject?.id !== id.did) {
                return false;
            }

            return this.addToHeld(credential, identity);
        }
        catch (error) {
            return false;
        }
    }

    async getCredential(id: string, options: IdentityOptions = {}): Promise<VerifiableCredential | null> {
        const identity = this.namedIdentity(options.identity);
        const did = await this.lookupDID(id);

        const vc = await this.decryptJSON(did, identity);

        if (!this.isVerifiableCredential(vc)) {
            return null;
        }

        return vc;
    }

    async removeCredential(id: string): Promise<boolean> {
        const did = await this.lookupDID(id);
        return this.removeFromHeld(did);
    }

    async listCredentials(id?: string): Promise<string[]> {
        const idInfo = await this.fetchIdInfo(id);
        return idInfo.held || [];
    }

    async publishCredential(
        did: string,
        options: { reveal?: boolean } = {}
    ): Promise<VerifiableCredential> {
        const { reveal = false } = options;

        const id = await this.fetchIdInfo();
        const credential = await this.lookupDID(did);
        const vc = await this.decryptJSON(credential);
        if (!this.isVerifiableCredential(vc)) {
            throw new InvalidParameterError("did is not a credential");
        }

        if (vc.credentialSubject?.id !== id.did) {
            throw new InvalidParameterError('only subject can publish a credential');
        }

        const doc = await this.resolveDID(id.did);

        if (!doc.didDocumentData) {
            doc.didDocumentData = {};
        }

        const data = doc.didDocumentData as { manifest?: Record<string, unknown> };

        if (!data.manifest) {
            data.manifest = {};
        }

        if (!reveal) {
            // Remove the claim values, keep only the subject id
            vc.credentialSubject = { id: vc.credentialSubject!.id };
        }

        data.manifest[credential] = vc;

        const ok = await this.updateDID(id.did, { didDocumentData: doc.didDocumentData });
        if (ok) {
            return vc;
        }

        throw new KeymasterError('update DID failed');
    }

    async unpublishCredential(did: string): Promise<string> {
        const id = await this.fetchIdInfo();
        const doc = await this.resolveDID(id.did);
        const credential = await this.lookupDID(did);
        const data = doc.didDocumentData as { manifest?: Record<string, unknown> };

        if (credential && data.manifest && credential in data.manifest) {
            delete data.manifest[credential];
            await this.updateDID(id.did, { didDocumentData: doc.didDocumentData });

            return `OK credential ${did} removed from manifest`;
        }

        throw new InvalidParameterError('did');
    }

    async createChallenge(
        challenge: Challenge = {},
        options: CreateAssetOptions = {}
    ): Promise<string> {

        if (!challenge || typeof challenge !== 'object' || Array.isArray(challenge)) {
            throw new InvalidParameterError('challenge');
        }

        if (challenge.credentials && !Array.isArray(challenge.credentials)) {
            throw new InvalidParameterError('challenge.credentials');

            // TBD validate each credential spec
        }

        if (!options.registry) {
            options.registry = this.ephemeralRegistry;
        }

        if (!options.validUntil) {
            const expires = new Date();
            expires.setHours(expires.getHours() + 1); // Add 1 hour
            options.validUntil = expires.toISOString();
        }

        return this.createAsset({ challenge }, options);
    }

    // The verifiable credentials the current ID holds as their subject.
    private async heldCredentials(): Promise<{ did: string, credential: VerifiableCredential }[]> {
        const id = await this.fetchIdInfo();
        const held = [];

        for (const did of id.held ?? []) {
            try {
                const credential = await this.decryptJSON(did);

                // A credential the ID issued rather than holds is not its to present.
                if (this.isVerifiableCredential(credential) && credential.credentialSubject?.id === id.did) {
                    held.push({ did, credential });
                }
            }
            catch (error) {
                // Not encrypted, so can't be a VC
            }
        }

        return held;
    }

    async createResponse(
        challengeDID: string,
        options: CreateResponseOptions = {}
    ): Promise<string> {
        let { retries = 0, delay = 1000 } = options;

        if (!options.registry) {
            options.registry = this.ephemeralRegistry;
        }

        if (!options.validUntil) {
            const expires = new Date();
            expires.setHours(expires.getHours() + 1); // Add 1 hour
            options.validUntil = expires.toISOString();
        }

        let doc;

        while (retries >= 0) {
            try {
                doc = await this.resolveDID(challengeDID);
                break;
            } catch (error) {
                if (retries === 0) throw error; // If no retries left, throw the error
                retries--; // Decrease the retry count
                await new Promise(resolve => setTimeout(resolve, delay)); // Wait for delay milleseconds
            }
        }
        if (!doc!) {
            throw new InvalidParameterError('challengeDID does not resolve');
        }

        const result = await this.resolveAsset(challengeDID);
        if (!result) {
            throw new InvalidParameterError('challengeDID');
        }

        const challenge = (result as { challenge?: Challenge }).challenge;
        if (!challenge) {
            throw new InvalidParameterError('challengeDID');
        }

        const requestor = doc.didDocument?.controller;
        if (!requestor) {
            throw new InvalidParameterError('requestor undefined');
        }

        if (Keymaster.challengeExpired(doc)) {
            throw new InvalidParameterError('challenge expired');
        }

        // TBD test for VC expiry too
        const requests = challenge.credentials ?? [];
        const held = requests.length ? await this.heldCredentials() : [];
        const assigned = assignRequests(requests.map(request =>
            held.flatMap(({ credential }, index) => meetsRequest(credential, request) ? [index] : [])));
        const matches = assigned.filter(index => index >= 0).map(index => held[index].did);

        const pairs = [];

        for (let vcDid of matches) {
            const plaintext = await this.decryptMessage(vcDid);
            const vpDid = await this.encryptMessage(plaintext, requestor, { ...options, includeHash: true });
            pairs.push({ vc: vcDid, vp: vpDid });
        }

        const requested = challenge.credentials?.length ?? 0;
        const fulfilled = matches.length;
        const match = (requested === fulfilled);

        const response = {
            challenge: challengeDID,
            credentials: pairs,
            requested: requested,
            fulfilled: fulfilled,
            match: match
        };

        return await this.encryptJSON({ response }, requestor!, options);
    }

    // RFC 3339 date-time with a required offset. Date.parse alone accepts
    // other formats and rolls impossible dates over, and a time without an
    // offset would name a different instant on each host.
    private static isRfc3339DateTime(value: unknown): value is string {
        const match = typeof value === 'string'
            && /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(value);

        if (!match) {
            return false;
        }

        const [, year, month, day, hour, minute, second, , , offsetHour, offsetMinute] = match.map(Number);
        const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();

        return year >= 1 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth
            && hour <= 23 && minute <= 59 && second <= 59
            && (Number.isNaN(offsetHour) || (offsetHour <= 23 && offsetMinute <= 59));
    }

    // Resolves a DID read by historical response verification. Gatekeeper
    // answers a cutoff before creation with the creation version, which is not
    // the requested context and is refused here. A sequence the history does
    // not reach it reports as not found, as it does an unknown DID; an older
    // Gatekeeper answered it with the latest version. Both are refused as a
    // version that was not found.
    private async resolveHistorical(
        did: string,
        label: string,
        versionTime: string,
        versionSequence?: number
    ): Promise<DidCidDocument> {
        let doc: DidCidDocument;

        try {
            doc = await this.resolveDID(did, versionSequence === undefined ? { versionTime } : { versionSequence });
        }
        catch (error) {
            // Only what resolveDID raises for `notFound`. A transport failure or
            // another resolution error is not a missing version.
            const { type, detail } = error as { type?: string, detail?: string };

            if (versionSequence === undefined || type !== InvalidDIDError.type || detail !== 'unknown') {
                throw error;
            }

            // Throws again when it is the DID that is unknown, not the version.
            await this.resolveDID(did);
            throw new InvalidParameterError(`${label} version ${versionSequence} not found`);
        }

        const metadata = doc.didDocumentMetadata;
        const cutoff = Date.parse(versionTime);

        if (versionSequence !== undefined) {
            if (metadata?.versionSequence !== String(versionSequence)) {
                throw new InvalidParameterError(`${label} version ${versionSequence} not found`);
            }

            const selected = metadata.deleted ?? metadata.updated ?? metadata.created;

            if (!selected || Date.parse(selected) > cutoff) {
                throw new InvalidParameterError(`${label} version ${versionSequence} is later than versionTime`);
            }
        }
        else if (!metadata?.created || Date.parse(metadata.created) > cutoff) {
            throw new InvalidParameterError(`${label} did not exist at versionTime`);
        }

        return doc;
    }

    async verifyResponse(
        responseDID: string,
        options: VerifyResponseOptions = {}
    ): Promise<ChallengeResponse> {
        let { retries = 0, delay = 1000 } = options;
        const { versionTime, versionSequence } = options;
        const identity = this.namedIdentity(options.identity);

        if (versionTime !== undefined && !Keymaster.isRfc3339DateTime(versionTime)) {
            throw new InvalidParameterError('versionTime');
        }

        if (versionSequence !== undefined) {
            if (!Number.isInteger(versionSequence) || versionSequence < 1) {
                throw new InvalidParameterError('versionSequence');
            }

            // A response version does not determine when its references were
            // checked, so the caller must name that context explicitly.
            if (versionTime === undefined) {
                throw new InvalidParameterError('versionSequence requires versionTime');
            }
        }

        const resolve = (did: string, label: string, sequence?: number) => versionTime === undefined
            ? this.resolveDID(did)
            : this.resolveHistorical(did, label, versionTime, sequence);

        let responseDoc;

        while (retries >= 0) {
            try {
                responseDoc = await resolve(responseDID, 'responseDID', versionSequence);
                break;
            } catch (error) {
                if (retries === 0) throw error; // If no retries left, throw the error
                retries--; // Decrease the retry count
                await new Promise(resolve => setTimeout(resolve, delay)); // Wait for delay milliseconds
            }
        }
        if (!responseDoc!) {
            throw new InvalidParameterError('responseDID does not resolve');
        }

        const wrapper = await this.decryptResolvedJSON(responseDoc, identity);
        if (typeof wrapper !== 'object' || !wrapper || !('response' in wrapper)) {
            throw new InvalidParameterError('responseDID not a valid challenge response');
        }
        const { response } = wrapper as { response: ChallengeResponse };

        if (!response || typeof response !== 'object' || typeof response.challenge !== 'string' || !Array.isArray(response.credentials)) {
            throw new InvalidParameterError('responseDID not a valid challenge response');
        }

        const challengeDoc = await resolve(response.challenge, 'challenge');
        const result = this.assetData(challengeDoc);
        if (!result) {
            throw new InvalidParameterError('challenge not found');
        }

        const challenge = (result as { challenge?: Challenge }).challenge;
        if (!challenge) {
            throw new InvalidParameterError('challengeDID');
        }

        const requests = challenge.credentials ?? [];
        const presented = new Set<string>();
        const accepted: VerifiableCredential[] = [];
        // The response's own contents are its author's to write, and may name
        // a responder of their choosing.
        delete response.responder;
        const responder = this.responderOf(responseDoc);

        for (let credential of response.credentials) {
            // Older Python responses embedded the credential itself, which
            // nothing binds to the credential DID it names.
            if (typeof credential?.vc !== 'string' || typeof credential?.vp !== 'string' || presented.has(credential.vc)) {
                continue;
            }

            const vcDoc = await resolve(credential.vc, 'credential');
            const vcData = this.assetData(vcDoc);
            const vpDoc = await resolve(credential.vp, 'presentation');
            const vpData = this.assetData(vpDoc);

            const castVCData = vcData as { encrypted?: EncryptedMessage };
            const castVPData = vpData as { encrypted?: EncryptedMessage };

            if (!vcData || !vpData || !castVCData.encrypted || !castVPData.encrypted) {
                // VC revoked
                continue;
            }

            const vcHash = castVCData.encrypted;
            const vpHash = castVPData.encrypted;

            // Without a hash on both, nothing shows the presentation carries
            // the credential's current content.
            if (!vcHash.cipher_hash || vcHash.cipher_hash !== vpHash.cipher_hash) {
                continue;
            }

            const vp = await this.decryptResolvedJSON(vpDoc, identity) as VerifiableCredential;

            if (!vp || typeof vp !== 'object' || !vp.type || !Array.isArray(vp.type)) {
                continue;
            }

            // Any key can sign; only a proof by the named issuer vouches for it.
            if (typeof vp.issuer !== 'string' || !await this.verifyProofBy(vp, vp.issuer)) {
                continue;
            }

            // The credential must live at the DID presented for it, or a holder
            // could copy a revoked one to a fresh asset. Credentials name their
            // asset in `id` (#948); earlier ones are bound by the issuer
            // controlling the asset.
            if (vp.id !== undefined ? vp.id !== credential.vc : vcDoc.didDocument?.controller !== vp.issuer) {
                continue;
            }

            // A credential vouches only for its subject, so it counts only when
            // the responder presents it about themselves. Anyone it was shown
            // to, or who reads a published copy, could present it otherwise.
            if (responder === undefined || vp.credentialSubject?.id !== responder) {
                continue;
            }

            presented.add(credential.vc);
            accepted.push(vp);
        }

        // Each request is met by at most one credential, and each credential
        // meets at most one request.
        const assigned = assignRequests(requests.map(request =>
            accepted.flatMap((vp, index) => meetsRequest(vp, request) ? [index] : [])));
        const used = new Set(assigned);

        response.vps = accepted.filter((_, index) => used.has(index));

        if (responder !== undefined) {
            response.responder = responder;
        }
        response.match = responder !== undefined
            && assigned.every(index => index >= 0)
            && !Keymaster.challengeExpired(challengeDoc, versionTime);

        return response;
    }

    // A challenge can be answered, and its answers accepted, until its
    // validUntil. The time checked is when the answer is verified (or the
    // versionTime given), not the response's own creation time, which its
    // author chooses.
    private static challengeExpired(challengeDoc: DidCidDocument, at?: string): boolean {
        const validUntil = challengeDoc.didDocumentRegistration?.validUntil;
        if (!validUntil) {
            return false;
        }

        // An expiry that cannot be read, such as a leap second, which the
        // Gatekeeper accepts and Date.parse does not, counts as passed.
        const end = Date.parse(validUntil);
        const now = at === undefined ? Date.now() : Date.parse(at);
        return Number.isNaN(end) || now > end;
    }

    // Who answered a challenge: the controller of the response, when the
    // response is as it was created.
    //
    // A response's controller alone does not say. An asset's owner can
    // transfer it to any identity, which signs nothing, and can replace its
    // contents first. Nothing in the contents says either: they are encrypted
    // to the challenger by a key made for the purpose, not by the responder's.
    // The creation is signed by its controller and holds the contents that
    // controller gave it. So a response that has had any version after its
    // first has no responder and does not match: no later version shows who
    // wrote what it holds.
    private responderOf(responseDoc: DidCidDocument): string | undefined {
        const version = Number(responseDoc.didDocumentMetadata?.versionSequence);

        return version === 1 ? responseDoc.didDocument?.controller : undefined;
    }

    // Group methods (see groups.ts)
    createGroup(name: string, options: CreateAssetOptions = {}): Promise<string> { return this.groups.createGroup(name, options); }
    getGroup(id: string): Promise<Group | null> { return this.groups.getGroup(id); }
    addGroupMember(groupId: string, memberId: string): Promise<boolean> { return this.groups.addGroupMember(groupId, memberId); }
    removeGroupMember(groupId: string, memberId: string): Promise<boolean> { return this.groups.removeGroupMember(groupId, memberId); }
    testGroup(groupId: string, memberId?: string): Promise<boolean> { return this.groups.testGroup(groupId, memberId); }
    listGroups(owner?: string): Promise<string[]> { return this.groups.listGroups(owner); }

    private validateSchema(schema: unknown): boolean {
        try {
            // Attempt to instantiate the schema
            this.generateSchema(schema);
            return true;
        }
        catch (error) {
            return false;
        }
    }

    private generateSchema(schema: unknown): Record<string, unknown> {
        if (
            typeof schema !== 'object' ||
            !schema ||
            !('$schema' in schema) ||
            !('properties' in schema)
        ) {
            throw new InvalidParameterError('schema');
        }

        const template: Record<string, unknown> = {};

        const props = (schema as { properties: Record<string, unknown> }).properties;
        for (const property of Object.keys(props)) {
            template[property] = "TBD";
        }

        return template;
    }

    async createSchema(
        schema?: unknown,
        options: CreateAssetOptions = {}
    ): Promise<string> {
        if (!schema) {
            schema = DefaultSchema;
        }

        if (!this.validateSchema(schema)) {
            throw new InvalidParameterError('schema');
        }

        return this.createAsset({ schema }, options);
    }

    async getSchema(id: string): Promise<unknown | null> {
        const asset = await this.resolveAsset(id);
        if (!asset) {
            return null;
        }

        // TEMP during did:cid, return old version schemas
        const castOldAsset = asset as { properties?: unknown };
        if (castOldAsset.properties) {
            return asset;
        }

        const castAsset = asset as { schema?: unknown };
        if (!castAsset.schema) {
            return null;
        }

        return castAsset.schema;
    }

    async setSchema(
        id: string,
        schema: unknown
    ): Promise<boolean> {
        if (!this.validateSchema(schema)) {
            throw new InvalidParameterError('schema');
        }

        return this.mergeData(id, { schema });
    }

    // TBD add optional 2nd parameter that will validate JSON against the schema
    async testSchema(id: string): Promise<boolean> {
        try {
            const schema = await this.getSchema(id);

            // TBD Need a better way because any random object with keys can be a valid schema
            if (!schema || Object.keys(schema).length === 0) {
                return false;
            }

            return this.validateSchema(schema);
        }
        catch (error) {
            return false;
        }
    }

    async listSchemas(owner?: string): Promise<string[]> {
        const assets = await this.listAssets(owner);
        const schemas = [];

        for (const did of assets) {
            const isSchema = await this.testSchema(did);

            if (isSchema) {
                schemas.push(did);
            }
        }

        return schemas;
    }

    async createTemplate(schemaId: string): Promise<Record<string, unknown>> {
        const isSchema = await this.testSchema(schemaId);

        if (!isSchema) {
            throw new InvalidParameterError('schemaId');
        }

        const schemaDID = await this.lookupDID(schemaId);
        const schema = await this.getSchema(schemaDID);
        const template = this.generateSchema(schema);

        template['$schema'] = schemaDID;

        return template;
    }

    // Poll methods (see polls.ts)
    pollTemplate(): Promise<PollConfig> { return this.polls.pollTemplate(); }
    createPoll(config: PollConfig, options: VaultOptions = {}): Promise<string> { return this.polls.createPoll(config, options); }
    getPoll(id: string, identity?: string): Promise<PollConfig | null> { return this.polls.getPoll(id, identity); }
    testPoll(id: string): Promise<boolean> { return this.polls.testPoll(id); }
    listPolls(owner?: string): Promise<string[]> { return this.polls.listPolls(owner); }
    addPollVoter(pollId: string, memberId: string): Promise<boolean> { return this.polls.addPollVoter(pollId, memberId); }
    removePollVoter(pollId: string, memberId: string): Promise<boolean> { return this.polls.removePollVoter(pollId, memberId); }
    listPollVoters(pollId: string): Promise<Record<string, any>> { return this.polls.listPollVoters(pollId); }
    viewPoll(pollId: string): Promise<ViewPollResult> { return this.polls.viewPoll(pollId); }
    votePoll(pollId: string, vote: number, options: { registry?: string; validUntil?: string } = {}): Promise<string> { return this.polls.votePoll(pollId, vote, options); }
    sendPoll(pollId: string): Promise<string> { return this.polls.sendPoll(pollId); }
    sendBallot(ballotDid: string, pollId: string): Promise<string> { return this.polls.sendBallot(ballotDid, pollId); }
    viewBallot(ballotDid: string): Promise<ViewBallotResult> { return this.polls.viewBallot(ballotDid); }
    updatePoll(ballot: string, identity?: string): Promise<boolean> { return this.polls.updatePoll(ballot, identity); }
    publishPoll(pollId: string, options: { reveal?: boolean } = {}): Promise<boolean> { return this.polls.publishPoll(pollId, options); }
    unpublishPoll(pollId: string): Promise<boolean> { return this.polls.unpublishPoll(pollId); }

    async createVault(options: VaultOptions = {}): Promise<string> {
        const controller = this.namedIdentity(options.controller, 'controller');
        const id = await this.fetchIdInfo(controller);
        const idKeypair = await this.fetchKeyPair(controller);
        // version defaults to 1. To make version undefined (unit testing), set options.version to 0
        const version = typeof options.version === 'undefined'
            ? 1
            : (typeof options.version === 'number' && options.version === 1 ? options.version : undefined);
        const salt = this.cipher.generateRandomSalt();
        const vaultKeypair = this.cipher.generateRandomJwk();
        const keys = {};
        const config = this.cipher.encryptMessage(idKeypair!.publicJwk, JSON.stringify(options));
        const publicJwk = options.secretMembers ? idKeypair!.publicJwk : vaultKeypair.publicJwk; // If secret, encrypt for the owner only
        const members = this.cipher.encryptMessage(publicJwk, JSON.stringify({}));
        const items = this.cipher.encryptMessage(vaultKeypair.publicJwk, JSON.stringify({}));
        const sha256 = this.cipher.hashJSON({});
        const vault = {
            version,
            publicJwk: vaultKeypair.publicJwk,
            salt,
            config,
            members,
            keys,
            items,
            sha256,
        };

        await this.addMemberKey(vault, id.did, vaultKeypair.privateJwk);
        return this.createAsset({ vault }, options);
    }

    async getVault(vaultId: string, options?: ResolveDIDOptions): Promise<Vault> {
        const asset = await this.resolveAsset(vaultId, options) as { vault?: Vault };

        if (!asset.vault) {
            throw new InvalidParameterError('vaultId');
        }

        return asset.vault;
    }

    async testVault(id: string, options?: ResolveDIDOptions): Promise<boolean> {
        try {
            const vault = await this.getVault(id, options);
            return vault !== null;
        }
        catch (error) {
            return false;
        }
    }

    private generateSaltedId(vault: Vault, memberDID: string): string {
        if (!vault.version) {
            return this.cipher.hashMessage(vault.salt + memberDID);
        }

        const suffix = memberDID.split(':').pop() as string;
        return this.cipher.hashMessage(vault.salt + suffix);
    }

    private async decryptVault(vault: Vault, identity?: string) {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(identity);
        const myMemberId = this.generateSaltedId(vault, id.did);
        const myVaultKey = vault.keys[myMemberId];

        if (!myVaultKey) {
            throw new KeymasterError('No access to vault');
        }

        const privKeyJSON = await this.decryptWithDerivedKeys(wallet, id, vault.publicJwk, myVaultKey);
        const privateJwk = JSON.parse(privKeyJSON) as EcdsaJwkPrivate;

        let config: VaultOptions = {};
        let isOwner = false;
        try {
            const configJSON = await this.decryptWithDerivedKeys(wallet, id, vault.publicJwk, vault.config);
            config = JSON.parse(configJSON);
            isOwner = true;
        }
        catch (error) {
            // Can't decrypt config if not the owner
        }

        let members: Record<string, any> = {};

        if (config.secretMembers) {
            try {
                const membersJSON = await this.decryptWithDerivedKeys(wallet, id, vault.publicJwk, vault.members);
                members = JSON.parse(membersJSON);
            }
            catch (error) {
            }
        }
        else {
            try {
                const membersJSON = this.cipher.decryptMessage(privateJwk, vault.members, vault.publicJwk);
                members = JSON.parse(membersJSON);
            }
            catch (error) {
            }
        }

        const itemsJSON = this.cipher.decryptMessage(privateJwk, vault.items, vault.publicJwk);
        const items = JSON.parse(itemsJSON);

        return {
            isOwner,
            privateJwk,
            config,
            members,
            items,
        };
    }

    private async checkVaultOwner(vaultId: string, identity?: string): Promise<string> {
        const id = await this.fetchIdInfo(identity);
        const vaultDoc = await this.resolveDID(vaultId);
        const controller = vaultDoc.didDocument?.controller;

        if (controller !== id.did) {
            throw new KeymasterError('Only vault owner can modify the vault');
        }

        return controller
    }

    private async addMemberKey(vault: Vault, memberDID: string, privateJwk: EcdsaJwkPrivate): Promise<void> {
        const memberDoc = await this.resolveDID(memberDID, { confirm: true });
        const memberPublicJwk = this.getPublicKeyJwk(memberDoc);
        const memberKey = this.cipher.encryptMessage(memberPublicJwk, JSON.stringify(privateJwk));
        const memberKeyId = this.generateSaltedId(vault, memberDID);
        vault.keys[memberKeyId] = memberKey;
    }

    private async checkVaultVersion(vaultId: string, vault: Vault, identity?: string): Promise<void> {
        if (vault.version === 1) {
            return;
        }

        if (!vault.version) {
            const id = await this.fetchIdInfo(identity);
            const { privateJwk, members } = await this.decryptVault(vault, identity);

            vault.version = 1;
            vault.keys = {};

            await this.addMemberKey(vault, id.did, privateJwk);

            for (const memberDID of Object.keys(members)) {
                await this.addMemberKey(vault, memberDID, privateJwk);
            }

            await this.mergeData(vaultId, { vault });
            return;
        }

        throw new KeymasterError('Unsupported vault version');
    }

    getAgentDID(doc: DidCidDocument): string {
        if (doc.didDocumentRegistration?.type !== 'agent') {
            throw new KeymasterError('Document is not an agent');
        }

        const did = doc.didDocument?.id;

        if (!did) {
            throw new KeymasterError('Agent document does not have a DID');
        }

        return did;
    }

    async addVaultMember(vaultId: string, memberId: string, identity?: string): Promise<boolean> {
        const owner = await this.checkVaultOwner(vaultId, identity);

        const idKeypair = await this.fetchKeyPair(identity);
        const vault = await this.getVault(vaultId);
        const { privateJwk, config, members } = await this.decryptVault(vault, identity);
        const memberDoc = await this.resolveDID(memberId, { confirm: true });
        const memberDID = this.getAgentDID(memberDoc);

        // Don't allow adding the vault owner
        if (owner === memberDID) {
            return false;
        }

        members[memberDID] = { added: new Date().toISOString() };
        const publicJwk = config.secretMembers ? idKeypair!.publicJwk : vault.publicJwk;
        vault.members = this.cipher.encryptMessage(publicJwk, JSON.stringify(members));

        await this.addMemberKey(vault, memberDID, privateJwk);
        return this.mergeData(vaultId, { vault });
    }

    // Takes the member off the vault's member list and removes their copy of
    // the vault key from the current version. Earlier versions of the vault
    // still hold that copy, so the member can still read items added later
    // until the owner calls rotateVaultKey.
    async removeVaultMember(vaultId: string, memberId: string): Promise<boolean> {
        const owner = await this.checkVaultOwner(vaultId);

        const idKeypair = await this.fetchKeyPair();
        const vault = await this.getVault(vaultId);
        const { config, members } = await this.decryptVault(vault);
        const memberDoc = await this.resolveDID(memberId, { confirm: true });
        const memberDID = this.getAgentDID(memberDoc);

        // Don't allow removing the vault owner
        if (owner === memberDID) {
            return false;
        }

        delete members[memberDID];
        const publicJwk = config.secretMembers ? idKeypair!.publicJwk : vault.publicJwk;
        vault.members = this.cipher.encryptMessage(publicJwk, JSON.stringify(members));

        const memberKeyId = this.generateSaltedId(vault, memberDID);
        delete vault.keys[memberKeyId];

        return this.mergeData(vaultId, { vault });
    }

    // Gives the vault a new key pair, encrypts every item, the item list, the
    // member list and the config again, and gives a copy of the new private
    // key to the owner and each current member, in one new version. A member
    // removed earlier keeps the old key, which opens only what the vault held
    // before this version.
    async rotateVaultKey(vaultId: string): Promise<boolean> {
        await this.checkVaultOwner(vaultId);

        const id = await this.fetchIdInfo();
        const idKeypair = await this.fetchKeyPair();
        const vault = await this.getVault(vaultId);
        const { privateJwk, config, members, items } = await this.decryptVault(vault);
        const vaultKeypair = this.cipher.generateRandomJwk();
        const newItems: Record<string, any> = {};

        for (const [name, item] of Object.entries(items as Record<string, any>)) {
            const encryptedData = item.data || await this.gatekeeper.getText(item.cid);

            if (!encryptedData) {
                throw new KeymasterError(`Failed to retrieve data for item '${name}' (CID: ${item.cid})`);
            }

            const bytes = this.cipher.decryptBytes(privateJwk, encryptedData, vault.publicJwk);
            const reencrypted = this.cipher.encryptBytes(vaultKeypair.publicJwk, bytes);
            const cid = await this.gatekeeper.addText(reencrypted);
            const data = reencrypted.length < this.maxDataLength ? reencrypted : undefined;

            newItems[name] = { ...item, cid, data };
        }

        const membersJwk = config.secretMembers ? idKeypair!.publicJwk : vaultKeypair.publicJwk;

        vault.publicJwk = vaultKeypair.publicJwk;
        vault.config = this.cipher.encryptMessage(idKeypair!.publicJwk, JSON.stringify(config));
        vault.members = this.cipher.encryptMessage(membersJwk, JSON.stringify(members));
        vault.items = this.cipher.encryptMessage(vaultKeypair.publicJwk, JSON.stringify(newItems));
        vault.sha256 = this.cipher.hashJSON(newItems);
        vault.keys = {};

        await this.addMemberKey(vault, id.did, vaultKeypair.privateJwk);

        for (const did of Object.keys(members)) {
            await this.addMemberKey(vault, did, vaultKeypair.privateJwk);
        }

        return this.mergeData(vaultId, { vault });
    }

    async listVaultMembers(vaultId: string, identity?: string): Promise<Record<string, any>> {
        const vault = await this.getVault(vaultId);
        const { members, isOwner } = await this.decryptVault(vault, identity);

        if (isOwner) {
            await this.checkVaultVersion(vaultId, vault, identity);
        }

        return members;
    }

    async addVaultItem(vaultId: string, name: string, buffer: Buffer, identity?: string): Promise<boolean> {
        await this.checkVaultOwner(vaultId, identity);

        const vault = await this.getVault(vaultId);
        const { items } = await this.decryptVault(vault, identity);
        const validName = this.validateItemName(name);
        const encryptedData = this.cipher.encryptBytes(vault.publicJwk, buffer);
        const cid = await this.gatekeeper.addText(encryptedData);
        const sha256 = this.cipher.hashMessage(buffer);
        const type = await this.getMimeType(buffer);
        const data = encryptedData.length < this.maxDataLength ? encryptedData : undefined;

        items[validName] = {
            cid,
            sha256,
            bytes: buffer.length,
            type,
            added: new Date().toISOString(),
            data,
        };

        vault.items = this.cipher.encryptMessage(vault.publicJwk, JSON.stringify(items));
        vault.sha256 = this.cipher.hashJSON(items);

        return this.mergeData(vaultId, { vault });
    }

    async removeVaultItem(vaultId: string, name: string): Promise<boolean> {
        await this.checkVaultOwner(vaultId);

        const vault = await this.getVault(vaultId);
        const { items } = await this.decryptVault(vault);

        delete items[name];

        vault.items = this.cipher.encryptMessage(vault.publicJwk, JSON.stringify(items));
        vault.sha256 = this.cipher.hashJSON(items);
        return this.mergeData(vaultId, { vault });
    }

    async listVaultItems(vaultId: string, options?: ResolveDIDOptions, identity?: string): Promise<Record<string, any>> {
        const vault = await this.getVault(vaultId, options);
        const { items } = await this.decryptVault(vault, identity);

        return items;
    }

    async getVaultItem(vaultId: string, name: string, options?: ResolveDIDOptions, identity?: string): Promise<Buffer | null> {
        const vault = await this.getVault(vaultId, options);
        const { privateJwk, items } = await this.decryptVault(vault, identity);

        if (!items[name]) {
            return null;
        }

        const encryptedData = items[name].data || await this.gatekeeper.getText(items[name].cid);

        if (!encryptedData) {
            throw new KeymasterError(`Failed to retrieve data for item '${name}' (CID: ${items[name].cid})`);
        }

        const bytes = this.cipher.decryptBytes(privateJwk, encryptedData, vault.publicJwk);
        return Buffer.from(bytes);
    }

    async listDmail(options: ListDmailOptions = {}): Promise<Record<string, DmailItem>> {
        const identity = this.namedIdentity(options.identity);
        const tag = this.namedIdentity(options.tag, 'tag');
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(identity, wallet);
        const list = id.dmail || {};
        const dmailList: Record<string, DmailItem> = {};
        const nameList = await this.listAliases({ includeIDs: true });
        const didToName: Record<string, string> = Object.entries(nameList).reduce((acc, [name, did]) => {
            acc[did] = name;
            return acc;
        }, {} as Record<string, string>);

        // Selected by the tags in the wallet before anything is read.
        const selected = Object.keys(list).filter(did => tag === undefined || (list[did].tags ?? []).includes(tag));
        const histories = selected.length > 0 ? await this.gatekeeper.resolveVersions(selected) : [];

        for (const [index, did] of selected.entries()) {
            const tags = list[did].tags ?? [];
            const versions = histories[index] ?? [];
            const from = senderOf(versions);

            if (from === undefined) {
                continue;
            }

            const message = await this.getDmailMessage(did, undefined, identity);

            if (!message) {
                continue; // Skip if no dmail found for this DID
            }

            const docs = versions[versions.length - 1];
            const sender = didToName[from] ?? from;
            const date = docs.didDocumentMetadata?.updated ?? '';
            const to = message.to.map(did => didToName[did] ?? did);
            const cc = (message.cc ?? []).map(did => didToName[did] ?? did);
            const attachments = await this.listDmailAttachments(did, undefined, identity);

            dmailList[did] = {
                message,
                to,
                cc,
                tags,
                sender,
                date,
                attachments,
                docs,
            };
        }

        return dmailList;
    }

    verifyTagList(tags: string[]): string[] {
        if (!Array.isArray(tags)) {
            throw new InvalidParameterError('tags');
        }

        const tagSet = new Set<string>();

        for (const tag of tags) {
            try {
                tagSet.add(this.validateText(tag, 'tag'));
            }
            catch (error) {
                throw new InvalidParameterError(`Invalid tag: '${tag}'`);
            }
        }

        return tagSet.size > 0 ? Array.from(tagSet) : [];
    }

    async fileDmail(
        did: string,
        tags: string[],
        options: IdentityOptions = {}
    ): Promise<boolean> {
        const identity = this.namedIdentity(options.identity);
        const verifiedTags = this.verifyTagList(tags);
        await this.mutateWallet(async (wallet) => {
            const id = await this.fetchIdInfo(identity, wallet);
            if (!id.dmail) {
                id.dmail = {};
            }
            id.dmail[did] = { tags: verifiedTags };
        });
        return true;
    }

    async removeDmail(did: string): Promise<boolean> {
        await this.mutateWallet(async (wallet) => {
            const id = await this.fetchIdInfo(undefined, wallet);
            if (!id.dmail || !id.dmail[did]) {
                return;
            }
            delete id.dmail[did];
        });
        return true;
    }

    // `field` names the caller's field in errors. It defaults to the old value so
    // the other callers of this method keep their existing messages.
    async verifyRecipientList(list: string[], field = 'list'): Promise<string[]> {
        if (!Array.isArray(list)) {
            throw new InvalidParameterError(field);
        }

        const nameList = await this.listAliases({ includeIDs: true });
        let newList = [];

        for (const id of list) {
            if (typeof id !== 'string') {
                throw new InvalidParameterError(`Invalid recipient type: ${typeof id}`);
            }

            if (id in nameList) {
                const did = nameList[id];
                const isAgent = await this.testAgent(did);

                if (isAgent) {
                    newList.push(did);
                    continue;
                }

                throw new InvalidParameterError(`Invalid recipient: ${id}`);
            }

            try {
                const did = await this.lookupDID(id);
                const isAgent = await this.testAgent(did);

                if (isAgent) {
                    newList.push(did);
                    continue;
                }
            }
            catch {
                // Fall through to recipient-specific error below.
            }

            throw new InvalidParameterError(`Invalid recipient: ${id}`);
        }

        return newList;
    }

    async verifyDmail(message: DmailMessage): Promise<DmailMessage & { cc: string[] }> {
        // cc defaults because it is genuinely optional on the wire: a JSON file,
        // a REST body or a Python caller can omit it, and only TypeScript
        // callers were ever forced to pass one. It used to reach
        // verifyRecipientList as undefined and fail with "Invalid parameter:
        // list" -- a message naming an internal argument rather than the field
        // the caller left out (#424).
        //
        // Only an ABSENT field defaults. A present one is validated whatever it
        // holds, so `"cc": null` still fails as the non-list it is: the bug was
        // an omitted field, and relaxing anything else would quietly widen what
        // the endpoint accepts.
        const to = await this.verifyRecipientList(message.to === undefined ? [] : message.to, 'dmail.to');
        const cc = await this.verifyRecipientList(message.cc === undefined ? [] : message.cc, 'dmail.cc');

        if (to.length === 0) {
            throw new InvalidParameterError('dmail.to');
        }

        if (!message.subject || typeof message.subject !== 'string' || message.subject.trim() === '') {
            throw new InvalidParameterError('dmail.subject');
        }

        if (!message.body || typeof message.body !== 'string' || message.body.trim() === '') {
            throw new InvalidParameterError('dmail.body');
        }

        return {
            ...message,
            to,
            cc,
        };
    }

    async createDmail(
        message: DmailMessage,
        options: VaultOptions = {}
    ): Promise<string> {
        const controller = this.namedIdentity(options.controller, 'controller');
        const dmail = await this.verifyDmail(message);
        const did = await this.createVault(options);

        for (const toDID of dmail.to) {
            await this.addVaultMember(did, toDID, controller);
        }

        for (const ccDID of dmail.cc) {
            await this.addVaultMember(did, ccDID, controller);
        }

        const buffer = Buffer.from(JSON.stringify({ dmail }), 'utf-8');
        await this.addVaultItem(did, DmailTags.DMAIL, buffer, controller);
        await this.fileDmail(did, [DmailTags.DRAFT], { identity: controller });

        return did;
    }

    async updateDmail(
        did: string,
        message: DmailMessage
    ): Promise<boolean> {
        const dmail = await this.verifyDmail(message);

        for (const toDID of dmail.to) {
            await this.addVaultMember(did, toDID);
        }

        for (const ccDID of dmail.cc) {
            await this.addVaultMember(did, ccDID);
        }

        const buffer = Buffer.from(JSON.stringify({ dmail }), 'utf-8');
        return this.addVaultItem(did, DmailTags.DMAIL, buffer);
    }

    async sendDmail(did: string, options: IdentityOptions = {}): Promise<string | null> {
        const identity = this.namedIdentity(options.identity);
        const dmail = await this.getDmailMessage(did, undefined, identity);

        if (!dmail) {
            return null;
        }

        const registry = this.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(); // Default to 7 days
        const message: NoticeMessage = {
            to: [...dmail.to, ...(dmail.cc ?? [])],
            dids: [did],
        };

        const notice = await this.createNotice(message, { registry, validUntil, controller: identity });

        if (notice) {
            await this.fileDmail(did, [DmailTags.SENT], { identity });
        }

        return notice;
    }

    async getDmailMessage(did: string, options?: ResolveDIDOptions, identity?: string): Promise<DmailMessage | null> {
        const isVault = await this.testVault(did, options);

        if (!isVault) {
            return null;
        }

        const buffer = await this.getVaultItem(did, DmailTags.DMAIL, options, identity);

        if (!buffer) {
            return null;
        }

        try {
            const data = JSON.parse(buffer.toString('utf-8'));
            return data.dmail as DmailMessage;
        }
        catch (error) {
            return null;
        }
    }

    async listDmailAttachments(did: string, options?: ResolveDIDOptions, identity?: string): Promise<Record<string, any>> {
        let items = await this.listVaultItems(did, options, identity);

        delete items[DmailTags.DMAIL]; // Remove the dmail item itself from attachments

        return items;
    }

    async addDmailAttachment(
        did: string,
        name: string,
        buffer: Buffer,
        options: IdentityOptions = {}
    ): Promise<boolean> {
        const identity = this.namedIdentity(options.identity);

        if (name === DmailTags.DMAIL) {
            throw new InvalidParameterError('Cannot add attachment with reserved name "dmail"');
        }

        return this.addVaultItem(did, name, buffer, identity);
    }

    async removeDmailAttachment(
        did: string,
        name: string
    ): Promise<boolean> {
        if (name === DmailTags.DMAIL) {
            throw new InvalidParameterError('Cannot remove attachment with reserved name "dmail"');
        }

        return this.removeVaultItem(did, name);
    }

    async getDmailAttachment(
        did: string,
        name: string
    ): Promise<Buffer | null> {
        return this.getVaultItem(did, name);
    }

    async importDmail(did: string, identity?: string): Promise<boolean> {
        const dmail = await this.getDmailMessage(did, undefined, identity);

        if (!dmail) {
            return false;
        }

        return this.fileDmail(did, [DmailTags.INBOX, DmailTags.UNREAD], { identity });
    }

    async verifyDIDList(didList: string[]): Promise<string[]> {
        if (!Array.isArray(didList)) {
            throw new InvalidParameterError('didList');
        }

        for (const did of didList) {
            if (!isValidDID(did)) {
                throw new InvalidParameterError(`Invalid DID: ${did}`);
            }
        }

        return didList;
    }

    async verifyNotice(notice: NoticeMessage): Promise<NoticeMessage> {
        const to = await this.verifyRecipientList(notice.to);
        const dids = await this.verifyDIDList(notice.dids);

        if (to.length === 0) {
            throw new InvalidParameterError('notice.to');
        }

        if (dids.length === 0) {
            throw new InvalidParameterError('notice.dids');
        }

        return { to, dids };
    }

    async createNotice(
        message: NoticeMessage,
        options: CreateAssetOptions = {}
    ): Promise<string> {
        const notice = await this.verifyNotice(message);
        return this.createAsset({ notice }, options);
    }

    async updateNotice(
        id: string,
        message: NoticeMessage,
    ): Promise<boolean> {
        const notice = await this.verifyNotice(message);
        return this.mergeData(id, { notice });
    }

    async addToNotices(
        did: string,
        tags: string[],
        identity?: string
    ): Promise<boolean> {
        const verifiedTags = this.verifyTagList(tags);
        await this.mutateWallet(async (wallet) => {
            const id = await this.fetchIdInfo(identity, wallet);
            if (!id.notices) id.notices = {};
            id.notices[did] = { tags: verifiedTags };
        });
        return true;
    }

    async importNotice(did: string, identity?: string): Promise<boolean> {
        const wallet = await this.loadStoredWallet();
        const id = await this.fetchIdInfo(identity, wallet);

        if (id.notices && id.notices[did]) {
            return true; // Already imported
        }

        const asset = await this.resolveAsset(did) as { notice?: NoticeMessage };

        if (!asset || !asset.notice) {
            return false; // Not a notice
        }

        if (!asset.notice.to.includes(id.did)) {
            return false; // Not for this user
        }

        for (const noticeDID of asset.notice.dids) {
            const dmail = await this.getDmailMessage(noticeDID, undefined, identity);

            if (dmail) {
                const imported = await this.importDmail(noticeDID, identity);

                if (imported) {
                    await this.addToNotices(did, [NoticeTags.DMAIL], identity);
                }

                continue;
            }

            const isBallot = await this.polls.isBallot(noticeDID, identity);

            if (isBallot) {
                let imported = false;
                try {
                    imported = await this.updatePoll(noticeDID, identity);
                } catch { }

                if (imported) {
                    await this.addToNotices(did, [NoticeTags.BALLOT], identity);
                }

                continue;
            }

            const poll = await this.getPoll(noticeDID, identity);

            if (poll) {
                const names = await this.listAliases();
                if (!Object.values(names).includes(noticeDID)) {
                    await this.addUnaliasedPoll(noticeDID, poll.name);
                }
                await this.addToNotices(did, [NoticeTags.POLL], identity);

                continue;
            }

            const isCredential = await this.acceptCredential(noticeDID, identity);

            if (isCredential) {
                await this.addToNotices(did, [NoticeTags.CREDENTIAL], identity);
                continue;
            }

            return false;
        }

        return true;
    }

    async searchNotices(identity?: string): Promise<boolean> {
        const id = await this.fetchIdInfo(identity);

        if (!id.notices) {
            id.notices = {};
        }

        // Search for all notice DIDs sent to the current ID
        const where = {
            "notice.to[*]": {
                "$in": [id.did]
            }
        };

        let notices;

        try {
            // TBD search engine should not return expired notices
            notices = await this.gatekeeper.search({ where });
        }
        catch (error) {
            throw new KeymasterError('Failed to search for notices');
        }

        for (const notice of notices) {
            if (notice in id.notices) {
                continue; // Already imported
            }

            try {
                await this.importNotice(notice, identity);
            } catch (error) {
                continue; // Skip if notice is expired or invalid
            }
        }

        return true;
    }

    async cleanupNotices(identity?: string): Promise<boolean> {
        await this.mutateWallet(async (wallet) => {
            const id = await this.fetchIdInfo(identity, wallet);
            if (!id.notices) {
                return;
            }

            for (const nDid of Object.keys(id.notices)) {
                try {
                    const asset = await this.resolveAsset(nDid) as { notice?: NoticeMessage };
                    if (!asset || !asset.notice) {
                        delete id.notices[nDid]; // revoked or invalid
                    }
                } catch {
                    delete id.notices[nDid]; // expired/unresolvable
                }
            }
        });
        return true;
    }

    async refreshNotices(options: IdentityOptions = {}): Promise<boolean> {
        const identity = this.namedIdentity(options.identity);
        await this.searchNotices(identity);
        return this.cleanupNotices(identity);
    }

    // Version 2, with every owned list, so it opens in any Keymaster.
    async exportEncryptedWallet(): Promise<WalletEncFile> {
        const wallet = await this.loadWallet();
        return this.encryptWalletForStorage(wallet);
    }

    private async addUnaliasedPoll(did: string, name?: string): Promise<void> {
        const baseName = name || did.slice(-32);
        const aliases = await this.listAliases();

        let candidate = baseName;
        let suffix = 2;

        while (hasName(aliases, candidate)) {
            if (aliases[candidate] === did) {
                return; // Already aliased to this DID
            }
            candidate = `${baseName}-${suffix}`;
            suffix++;
        }

        try {
            await this.addAlias(candidate, did);
        } catch { }
    }

    // The passphrase-encrypted mnemonic uniquely identifies the wallet whose
    // seed a cached HD key belongs to. Used to detect when the cache is stale
    // for the wallet currently being encrypted (e.g. restoring one wallet into
    // an instance warmed by another) so we re-derive rather than encrypt under
    // the wrong key and brick the stored wallet.
    private hdkeyCacheId(seed: Seed): string | undefined {
        const enc = seed.mnemonicEnc;
        return enc ? `${enc.salt}.${enc.iv}.${enc.data}` : undefined;
    }

    // Returns the entry it resolved rather than the field it stored it in. A
    // caller reading `this._hdkeyCache` after its own await can be handed
    // another wallet's material, because anything that changes wallets between
    // the two continuations replaces it (#1052).
    private async getKeysFromCacheOrMnemonic(wallet: WalletFile): Promise<{ hdkey: any, seed: Uint8Array }> {
        const id = this.hdkeyCacheId(wallet.seed);
        if (this._hdkeyCache && id !== undefined && this._hdkeyCache.id === id) {
            return this._hdkeyCache;
        }

        const mnemonic = await this.getMnemonicForDerivation(wallet);
        const entry = {
            hdkey: this.cipher.generateHDKey(mnemonic),
            seed: this.cipher.mnemonicToSeed(mnemonic),
            id,
        };
        this._hdkeyCache = entry;
        return entry;
    }

    private async getHDKeyFromCacheOrMnemonic(wallet: WalletFile) {
        return (await this.getKeysFromCacheOrMnemonic(wallet)).hdkey;
    }

    // For the curves deriving off the BIP39 seed rather than the BIP32 node.
    // Decrypting the mnemonic is the expensive part and these keys are fetched
    // on every packed message, so they share the one cache entry.
    private async getSeedFromCacheOrMnemonic(wallet: WalletFile): Promise<Uint8Array> {
        return (await this.getKeysFromCacheOrMnemonic(wallet)).seed;
    }

    private async encryptWalletForStorage(decrypted: WalletFile): Promise<WalletEncFile> {
        const { version, seed, ...rest } = decrypted;

        const safeSeed: Seed = { mnemonicEnc: seed.mnemonicEnc };

        const hdkey = await this.getHDKeyFromCacheOrMnemonic(decrypted);
        const { publicJwk } = this.cipher.generateJwk(hdkey.privateKey!);

        const plaintext = JSON.stringify(rest);
        const enc = this.cipher.encryptMessage(publicJwk, plaintext);

        return { version: version!, seed: safeSeed, enc };
    }

    private async decryptWalletFromStorage(stored: WalletEncFile): Promise<WalletFile> {
        let mnemonic: string;
        try {
            mnemonic = await decryptWithPassphrase(stored.seed.mnemonicEnc!, this.passphrase);
        } catch (error: any) {
            const msg = error?.message || '';
            // OperationError: Web Crypto API (legacy); 'invalid ghash tag': @noble/ciphers
            if (error?.name === 'OperationError' || msg.includes('invalid ghash tag')) {
                throw new KeymasterError('Incorrect passphrase.');
            }
            throw error;
        }

        const hdkey = this.cipher.generateHDKey(mnemonic);
        this._hdkeyCache = { hdkey, seed: this.cipher.mnemonicToSeed(mnemonic), id: this.hdkeyCacheId(stored.seed) };
        const { publicJwk, privateJwk } = this.cipher.generateJwk(hdkey.privateKey!);

        const plaintext = this.cipher.decryptMessage(privateJwk, stored.enc, publicJwk);
        const data = JSON.parse(plaintext);

        const wallet: WalletFile = { version: stored.version, seed: stored.seed, ...data };
        return wallet;
    }

    private async decryptWallet(wallet: any): Promise<WalletFile> {
        if (isWalletEncFile(wallet)) {
            wallet = await this.decryptWalletFromStorage(wallet);
        }

        if (!isWalletFile(wallet)) {
            throw new KeymasterError("Unsupported wallet version.");
        }

        return wallet;
    }

    private async upgradeWallet(wallet: any): Promise<WalletFile> {
        if (wallet.version === 1) {
            if (wallet.names && !wallet.aliases) {
                wallet.aliases = wallet.names;
                delete wallet.names;
            }
            wallet.version = 2;
        }

        // Version 3 keeps its owned lists in the owned store.
        if (wallet.version !== 2 && wallet.version !== 3) {
            throw new KeymasterError("Unsupported wallet version.");
        }

        return wallet;
    }
}
