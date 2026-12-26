import { isCashuTokenMessage } from './didcomm-protocols.js';
import {
    InvalidParameterError,
    KeymasterError,
} from '@didcid/common/errors';
import type {
    DrawbridgeInterface,
    GatekeeperInterface,
    DidCidDocument,
} from '@didcid/clients/gatekeeper-types';
import type {
    DidCommReceivedMessage,
    DidCommUnpackResult,
    WalletFile,
} from '@didcid/keymaster/types';
import type {
    Cipher,
    OkpJwkPair,
    OkpJwkPublic,
} from '@didcid/cipher/types';
import {
    packDidCommMessage,
    unpackEncrypted,
    verifyJws,
    getEnvelopeInfo,
    didKeyToX25519,
    resolveDidPeer2,
    resolveDidPeer4,
    normalizeX25519PublicKey,
    wrapForward,
    parseForward,
    type PackOptions,
    type DidCommEnc,
} from '@didcid/cipher/didcomm';
import type Keymaster from './keymaster.js';

// The private members of the Keymaster that the DIDComm code uses.
export interface DidCommInternals {
    // The wallet as the Keymaster keeps it, without reading the owned store.
    loadStoredWallet: () => Promise<WalletFile>;
    readonly gatekeeper: GatekeeperInterface;
    readonly cipher: Cipher;
    getSeedFromCacheOrMnemonic(wallet: WalletFile): Promise<Uint8Array>;
    absoluteKeyId(ref: string, did: string): string;
    findVerificationMethod(doc: DidCidDocument, kid: string): NonNullable<NonNullable<DidCidDocument['didDocument']>['verificationMethod']>[number] | undefined;
    requireNodeCapability(capability: string, humanName: string): Promise<void>;
}

export class DidComm {
    // This node's own public DIDComm endpoint, fetched once and memoized.
    // `undefined` = not yet fetched; `null` = the node advertises none.
    private _nodeDidCommEndpoint?: string | null;

    constructor(private readonly keymaster: Keymaster, private readonly internals: DidCommInternals) { }

    // DIDComm key agreement keys, on SLIP-0010's Ed25519 ladder and converted
    // to X25519 -- the relationship did:key defines between a z6Mk key and the
    // key agreement key it resolves to. Deterministic from the wallet seed and
    // the identity's account, so it survives backup and recovery with nothing
    // stored, and any SLIP-0010 wallet given the mnemonic finds the same key.
    async fetchDidCommKeyPair(name?: string): Promise<OkpJwkPair> {
        const wallet = await this.internals.loadStoredWallet();
        const id = await this.keymaster.fetchIdInfo(name, wallet);
        const seed = await this.internals.getSeedFromCacheOrMnemonic(wallet);
        return this.internals.cipher.deriveX25519Jwk(seed, `m/44'/0'/${id.account}'/1'/0'`);
    }

    async publishDidComm(endpoint?: string, name?: string, routingKeys?: string[]): Promise<boolean> {
        // When no endpoint is given, auto-discover the node's public DIDComm
        // relay endpoint from the gateway (as publishLightning learns its public
        // host). A plain Gatekeeper returns nothing, so we publish the
        // key-agreement key only — pass an explicit endpoint to override.
        // If the node doesn't offer DIDComm, don't advertise a dead endpoint:
        // publish key-only (an explicit endpoint still overrides this).
        if (!endpoint) {
            const caps = await this.keymaster.getNodeCapabilities();
            if (!caps || caps.didcomm !== false) {
                const gateway = this.internals.gatekeeper as Partial<DrawbridgeInterface>;
                if (typeof gateway.getDidCommEndpoint === 'function') {
                    endpoint = (await gateway.getDidCommEndpoint()) || undefined;
                }
            }
        }
        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;
        const keypair = await this.keymaster.fetchDidCommKeyPair(name);
        const doc = await this.keymaster.resolveDID(did);
        const didDocument = { ...doc.didDocument! };

        const vmId = `${did}#key-agreement-1`;
        const verificationMethod = (didDocument.verificationMethod || []).filter(vm => vm.id !== vmId);
        verificationMethod.push({
            id: vmId,
            controller: did,
            type: 'JsonWebKey2020',
            publicKeyJwk: keypair.publicJwk,
        });
        didDocument.verificationMethod = verificationMethod;
        didDocument.keyAgreement = [vmId];

        const serviceId = `${did}#didcomm`;
        const services = (didDocument.service || []).filter(s => s.id !== serviceId);

        if (endpoint) {
            // Always the DIDComm v2 object form: didcomm-rust and the senders
            // built on it reject a bare string. Routing keys, when present, make
            // senders wrap in a Forward to the mediator.
            services.push({
                id: serviceId,
                type: 'DIDCommMessaging',
                serviceEndpoint: { uri: endpoint, accept: ['didcomm/v2'], routingKeys: routingKeys ?? [] },
            });
        }

        if (services.length > 0) {
            didDocument.service = services;
        }
        else {
            delete didDocument.service;
        }

        return this.keymaster.updateDID(did, { didDocument });
    }

    async unpublishDidComm(name?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;
        const doc = await this.keymaster.resolveDID(did);
        const didDocument = { ...doc.didDocument! };

        const vmId = `${did}#key-agreement-1`;
        const serviceId = `${did}#didcomm`;

        const verificationMethod = (didDocument.verificationMethod || []).filter(vm => vm.id !== vmId);
        if (verificationMethod.length > 0) {
            didDocument.verificationMethod = verificationMethod;
        }
        else {
            delete didDocument.verificationMethod;
        }

        delete didDocument.keyAgreement;

        const services = (didDocument.service || []).filter(s => s.id !== serviceId);
        if (services.length > 0) {
            didDocument.service = services;
        }
        else {
            delete didDocument.service;
        }

        return this.keymaster.updateDID(did, { didDocument });
    }

    // A key-agreement method may be listed in verificationMethod or, as DID Core
    // and did:peer:4 allow, embedded in keyAgreement itself.
    private findKeyAgreementMethod(doc: DidCidDocument, kid: string) {
        const did = doc.didDocument?.id;
        const vm = this.internals.findVerificationMethod(doc, kid);
        if (vm || !did) {
            return vm;
        }
        const target = this.internals.absoluteKeyId(kid, did);
        return ((doc.didDocument?.keyAgreement || []) as unknown[]).find(
            (method): method is NonNullable<typeof vm> => typeof (method as { id?: unknown })?.id === 'string'
                && this.internals.absoluteKeyId((method as { id: string }).id, did) === target);
    }

    resolveKeyAgreement(doc: DidCidDocument): { kid: string; publicJwk: OkpJwkPublic } {
        const refs = (doc.didDocument?.keyAgreement || []) as unknown[];
        if (refs.length === 0) {
            throw new KeymasterError('DID has no published keyAgreement key; call publishDidComm first');
        }
        // A JWE recipient kid must be a whole DID URL; did:peer:2 references
        // its methods relatively.
        const ref = typeof refs[0] === 'string' ? refs[0] : (refs[0] as { id?: unknown })?.id;
        if (typeof ref !== 'string') {
            throw new KeymasterError('keyAgreement verification method not found');
        }
        const did = doc.didDocument?.id;
        const kid = did ? this.internals.absoluteKeyId(ref, did) : ref;
        const vm = this.findKeyAgreementMethod(doc, kid);
        if (!vm) {
            throw new KeymasterError('keyAgreement verification method not found');
        }
        try {
            return { kid, publicJwk: normalizeX25519PublicKey(vm) };
        }
        catch {
            throw new KeymasterError('keyAgreement verification method is not an X25519 key');
        }
    }

    // Resolve a DID for DIDComm, supporting foreign methods so Archon agents
    // interoperate with non-Archon agents. did:key is resolved locally
    // (deterministic); everything else goes through the gatekeeper, which has a
    // universal-resolver fallback for did:web and other methods.
    private async resolveDidForDidComm(did: string): Promise<DidCidDocument> {
        if (did.startsWith('did:key:')) {
            const { kid, publicJwk } = didKeyToX25519(did);
            return {
                didDocument: {
                    id: did,
                    keyAgreement: [kid],
                    verificationMethod: [{ id: kid, controller: did, type: 'JsonWebKey2020', publicKeyJwk: publicJwk }],
                },
            };
        }
        // did:peer:2 is deterministic too, and universal resolvers often lack
        // the driver for it.
        if (did.startsWith('did:peer:2.')) {
            return { didDocument: resolveDidPeer2(did) } as DidCidDocument;
        }
        // So is long-form did:peer:4, whose document is embedded after its hash.
        if (did.startsWith('did:peer:4')) {
            return { didDocument: resolveDidPeer4(did) } as DidCidDocument;
        }
        return this.keymaster.resolveDID(did);
    }

    async packDidComm(
        message: Record<string, unknown>,
        to: string | string[],
        options: { sign?: boolean; anoncrypt?: boolean; encryption?: DidCommEnc; name?: string } = {}
    ): Promise<string> {
        const { sign = false, anoncrypt = false, encryption, name } = options;
        const recipientDids = Array.isArray(to) ? to : [to];
        if (recipientDids.length === 0) {
            throw new KeymasterError('At least one recipient is required');
        }

        const recipients = [];
        for (const recipientDid of recipientDids) {
            const recipientDoc = await this.resolveDidForDidComm(recipientDid);
            recipients.push(this.resolveKeyAgreement(recipientDoc));
        }

        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;

        // Spread the caller's message first, then force the protocol-controlled
        // headers so a caller can't override `typ`/`to` (or smuggle a `from` into
        // an anoncrypt envelope). `from` is set below only for authcrypt.
        const envelope: Record<string, unknown> = {
            ...message,
            id: (message.id as string) || this.internals.cipher.generateRandomSalt(),
            typ: 'application/didcomm-plain+json',
            to: recipientDids,
        };
        delete envelope.from;

        const packOptions: PackOptions = {};

        if (!anoncrypt) {
            envelope.from = did;
            const ownDoc = await this.keymaster.resolveDID(did);
            const ownKa = this.resolveKeyAgreement(ownDoc);
            const ka = await this.keymaster.fetchDidCommKeyPair(name);
            packOptions.sender = { kid: ownKa.kid, privateJwk: ka.privateJwk };
        }

        if (sign) {
            const keypair = await this.keymaster.fetchKeyPair(name);
            if (!keypair) {
                throw new KeymasterError('Unable to resolve signing key');
            }
            const ownDoc = await this.keymaster.resolveDID(did);
            const sigVm = ownDoc.didDocument?.verificationMethod?.[0];
            if (!sigVm?.id) {
                throw new KeymasterError('DID document has no signing verification method');
            }
            const signerKid = sigVm.id.startsWith('#') ? `${did}${sigVm.id}` : sigVm.id;
            packOptions.signer = { kid: signerKid, privateJwk: keypair.privateJwk };
        }

        if (encryption) {
            packOptions.enc = encryption;
        }

        return packDidCommMessage(envelope, recipients, packOptions);
    }

    // Authcrypt binds the sender to the envelope's `skid`; the plaintext `from`
    // header is just a claim inside it, and nothing else checks the two agree.
    // Without this, an authenticated sender can name any DID as `from` and every
    // consumer that trusts that header -- a wallet showing "authenticated", a
    // reply, an auto-response -- is addressing the wrong party.
    private static assertSenderMatchesEnvelope(
        message: any,
        metadata: { authenticated: boolean; sender?: string }
    ): void {
        if (!metadata.authenticated || !metadata.sender) {
            return;
        }
        const from = message?.from;
        if (typeof from !== 'string' || from.length === 0) {
            return;
        }
        const authenticatedDid = metadata.sender.split('#')[0];
        if (from !== authenticatedDid) {
            throw new KeymasterError(
                `DIDComm sender mismatch: message claims ${from} but is authenticated as ${authenticatedDid}`
            );
        }
    }

    // DIDComm v2 requires a signed message's `from` to match the signer and,
    // when the message is also authcrypted, the signer to match the envelope's
    // sender ("Message Layer Addressing Consistency"). The signature proves only
    // who signed; without these checks an anoncrypt message signed by Mallory
    // could claim `from: alice` and still report nonRepudiation.
    private static assertSignerMatchesSender(
        message: any,
        metadata: { authenticated: boolean; sender?: string; signer?: string }
    ): void {
        if (!metadata.signer) {
            return;
        }
        const signerDid = metadata.signer.split('#')[0];
        if (message && typeof message === 'object' && Object.hasOwn(message, 'from') && message.from !== signerDid) {
            throw new KeymasterError(
                `DIDComm signer mismatch: message claims ${message.from} but is signed by ${signerDid}`
            );
        }
        if (metadata.authenticated && metadata.sender) {
            const authenticatedDid = metadata.sender.split('#')[0];
            if (signerDid !== authenticatedDid) {
                throw new KeymasterError(
                    `DIDComm signer mismatch: message is signed by ${signerDid} but is authenticated as ${authenticatedDid}`
                );
            }
        }
    }

    async unpackDidComm(
        packed: string,
        options: { name?: string } = {}
    ): Promise<DidCommUnpackResult> {
        const { name } = options;
        const info = getEnvelopeInfo(packed);
        if (info.type !== 'encrypted') {
            throw new KeymasterError('Not a DIDComm encrypted message');
        }

        const id = await this.keymaster.fetchIdInfo(name);
        const ownDoc = await this.keymaster.resolveDID(id.did);
        const ownKa = this.resolveKeyAgreement(ownDoc);

        if (!info.kids?.includes(ownKa.kid)) {
            throw new KeymasterError('Message is not addressed to this identity');
        }

        let senderKey: OkpJwkPublic | undefined;
        if (info.skid) {
            const senderDoc = await this.resolveDidForDidComm(info.skid.split('#')[0]);
            const senderVm = this.findKeyAgreementMethod(senderDoc, info.skid);
            if (!senderVm) {
                throw new KeymasterError('Sender keyAgreement key not found');
            }
            try {
                senderKey = normalizeX25519PublicKey(senderVm);
            }
            catch {
                throw new KeymasterError('Sender keyAgreement key is not X25519');
            }
        }

        const ka = await this.keymaster.fetchDidCommKeyPair(name);
        const { plaintext } = unpackEncrypted(packed, { kid: ownKa.kid, privateJwk: ka.privateJwk }, senderKey);
        const text = new TextDecoder().decode(plaintext);
        const inner = JSON.parse(text);

        const metadata = {
            encrypted: true,
            authenticated: info.alg === 'ECDH-1PU+A256KW',
            nonRepudiation: false,
            sender: info.skid,
            signer: undefined as string | undefined,
        };

        if (inner && inner.signatures) {
            const jwsKid = inner.signatures[0]?.header?.kid;
            if (!jwsKid) {
                throw new KeymasterError('Signed message missing signer key id');
            }
            const signerDoc = await this.keymaster.resolveDID(jwsKid.split('#')[0]);
            const signerVm = this.internals.findVerificationMethod(signerDoc, jwsKid);
            if (!signerVm?.publicKeyJwk || signerVm.publicKeyJwk.kty !== 'EC') {
                throw new KeymasterError('Signer key not found or not secp256k1');
            }
            const { payload } = verifyJws(text, signerVm.publicKeyJwk);
            metadata.nonRepudiation = true;
            metadata.signer = jwsKid;
            const signedMessage = JSON.parse(new TextDecoder().decode(payload));
            DidComm.assertSignerMatchesSender(signedMessage, metadata);
            DidComm.assertSenderMatchesEnvelope(signedMessage, metadata);
            return { message: signedMessage, metadata };
        }

        DidComm.assertSenderMatchesEnvelope(inner, metadata);
        return { message: inner, metadata };
    }

    // The public DIDComm endpoint this node advertises (the same value
    // publishDidComm auto-discovers), used to recognise mail bound for a mailbox
    // that lives here. Memoized; null when the node advertises none.
    private async nodeDidCommEndpoint(): Promise<string | null> {
        if (this._nodeDidCommEndpoint !== undefined) {
            return this._nodeDidCommEndpoint;
        }
        const gateway = this.internals.gatekeeper as Partial<DrawbridgeInterface>;
        if (typeof gateway.getDidCommEndpoint !== 'function') {
            this._nodeDidCommEndpoint = null;
            return null;
        }
        try {
            this._nodeDidCommEndpoint = (await gateway.getDidCommEndpoint()) || null;
        }
        catch {
            this._nodeDidCommEndpoint = null;
        }
        return this._nodeDidCommEndpoint;
    }

    // Compare endpoints the way two publishers of the same node would write them:
    // case-insensitive scheme and host, trailing slashes ignored.
    private static sameDidCommEndpoint(a: string, b: string): boolean {
        const normalize = (value: string): string => {
            try {
                const url = new URL(value);
                return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, '')}`;
            }
            catch {
                return value.replace(/\/+$/, '');
            }
        };
        return normalize(a) === normalize(b);
    }

    private async resolveDidCommEndpoint(did: string): Promise<{ uri: string; routingKeys: string[] } | undefined> {
        const doc = await this.resolveDidForDidComm(did);
        const service = (doc.didDocument?.service || []).find(s => s.type === 'DIDCommMessaging');
        if (!service) {
            return undefined;
        }
        const endpoint = service.serviceEndpoint as unknown;
        if (typeof endpoint === 'string') {
            return { uri: endpoint, routingKeys: [] };
        }
        // DIDComm object form: { uri, accept, routingKeys }
        if (endpoint && typeof (endpoint as any).uri === 'string') {
            return { uri: (endpoint as any).uri, routingKeys: (endpoint as any).routingKeys || [] };
        }
        return undefined;
    }

    private async resolveX25519Key(kid: string): Promise<OkpJwkPublic> {
        const doc = await this.resolveDidForDidComm(kid.split('#')[0]);
        const vm = this.findKeyAgreementMethod(doc, kid);
        if (!vm) {
            throw new KeymasterError(`key ${kid} not found`);
        }
        try {
            return normalizeX25519PublicKey(vm);
        }
        catch {
            throw new KeymasterError(`key ${kid} is not an X25519 key`);
        }
    }

    // A routing key (from a recipient's DIDCommMessaging service or a
    // coordinate-mediation grant) may be a full key id (`did#frag`) or a bare
    // DID (the `routing_did` grant form, whose key-agreement key is used).
    private async resolveRoutingKey(routingKey: string): Promise<{ kid: string; publicJwk: OkpJwkPublic }> {
        if (routingKey.includes('#')) {
            return { kid: routingKey, publicJwk: await this.resolveX25519Key(routingKey) };
        }
        const doc = await this.resolveDidForDidComm(routingKey);
        return this.resolveKeyAgreement(doc);
    }

    // GET a challenge from the DIDComm gateway, turning an unreachable gateway into
    // a clear error (not undici's bare "fetch failed") and a non-2xx into a status.
    private async fetchDidCommChallenge(base: string, context: string): Promise<string> {
        let response: Response;
        try {
            response = await fetch(`${base}/api/v1/challenge`);
        }
        catch {
            throw new KeymasterError(`${context}: could not reach the DIDComm gateway at ${base}`);
        }
        if (!response.ok) {
            throw new KeymasterError(`${context}: gateway challenge request returned ${response.status}`);
        }
        return (await response.json()).challenge;
    }

    // The local DIDComm gateway: Drawbridge's `/didcomm` proxy in front of the
    // relay, derived from the node URL the keymaster already uses.
    // Every gateway interaction (sending, and reading your own mailbox) goes here.
    // Reading your mailbox must NOT use your published public endpoint: that may be
    // a `.onion` the client can't dial directly, and routing out through Tor to
    // reach your own relay is nonsense. An explicit endpoint (e.g. CLI --endpoint)
    // wins.
    private didcommGatewayBase(override?: string): string {
        const nodeUrl = (this.internals.gatekeeper as { url?: string }).url?.replace(/\/+$/, '');
        const base = (override ?? (nodeUrl ? `${nodeUrl}/didcomm` : undefined))?.replace(/\/+$/, '');
        if (!base) {
            throw new KeymasterError('cannot reach the DIDComm gateway: no node URL configured');
        }
        return base;
    }

    // Pack a message and hand each sealed envelope to the DIDComm service for
    // delivery. The keymaster does crypto only (pack, resolve, Forward-wrap); the
    // service owns transport — egress, retries, and Tor for `.onion` recipients —
    // so this never dials recipients directly.
    // Returns the stored message ids per delivery.
    async sendDidComm(
        message: Record<string, unknown>,
        to: string | string[],
        options: { sign?: boolean; anoncrypt?: boolean; encryption?: DidCommEnc; name?: string } = {}
    ): Promise<string[]> {
        const serviceBase = this.didcommGatewayBase();
        await this.internals.requireNodeCapability('didcomm', 'DIDComm messaging');
        const recipientDids = Array.isArray(to) ? to : [to];
        const packed = await this.keymaster.packDidComm(message, recipientDids, options);

        const keypair = await this.keymaster.fetchKeyPair(options.name);
        if (!keypair) {
            throw new KeymasterError('unable to resolve signing key');
        }
        const senderDid = (await this.keymaster.fetchIdInfo(options.name)).did;

        const ids: string[] = [];
        for (const recipientDid of recipientDids) {
            const endpoint = await this.resolveDidCommEndpoint(recipientDid);
            if (!endpoint) {
                throw new KeymasterError(`recipient ${recipientDid} has no DIDCommMessaging endpoint`);
            }

            let envelope = packed;
            let deliveryUri = endpoint.uri;
            let mediated = false;
            // If the recipient is behind a mediator, wrap the packed message in a
            // Forward addressed to the mediator's routing key (crypto, so it stays here).
            if (endpoint.routingKeys.length > 0) {
                const recipientDoc = await this.resolveDidForDidComm(recipientDid);
                const recipientKa = this.resolveKeyAgreement(recipientDoc);
                const routing = await this.resolveRoutingKey(endpoint.routingKeys[0]);
                envelope = wrapForward(packed, recipientKa.kid, { kid: routing.kid, publicJwk: routing.publicJwk });
                mediated = true;
            }
            // A service uri that is a DID names the recipient's mediator (the
            // coordinate-mediation routing_did): deliver to the mediator's own
            // endpoint, in a Forward for its key-agreement key whose `next` is
            // the recipient DID the mediator registered.
            else if (endpoint.uri.startsWith('did:')) {
                const { uri, routing } = await this.resolveMediator(endpoint.uri, recipientDid);
                envelope = wrapForward(packed, recipientDid, { kid: routing.kid, publicJwk: routing.publicJwk });
                deliveryUri = uri;
                mediated = true;
            }

            // A recipient whose mailbox is on this node needs no egress: deposit
            // straight into the local relay. Without this, sending to your own
            // identity leaves the node and comes back -- and with an
            // auto-discovered `.onion` endpoint that means a full Tor round trip,
            // which fails outright on a node that runs no Tor. Mirror of
            // receive/mediate, which read the local gateway rather than the
            // published endpoint. Skipped when a mediator is in the path, whose
            // Forward envelope is addressed elsewhere by design.
            const nodeEndpoint = await this.nodeDidCommEndpoint();
            if (!mediated && nodeEndpoint && DidComm.sameDidCommEndpoint(deliveryUri, nodeEndpoint)) {
                const localResponse = await fetch(`${serviceBase}/api/v1/messages`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/didcomm-encrypted+json' },
                    body: envelope,
                });
                if (!localResponse.ok) {
                    const localDetail = await localResponse.json().then(body => body?.error).catch(() => undefined);
                    const localSuffix = localDetail ? ` (${localDetail})` : '';
                    throw new KeymasterError(
                        `DIDComm delivery to ${recipientDid} failed: ${localResponse.status}${localSuffix}`
                    );
                }
                const localData = await localResponse.json();
                ids.push(...(localData.ids || []));
                continue;
            }

            // Authenticated hand-off to the service (signed challenge proving we
            // control senderDid), which delivers the opaque envelope to the recipient.
            const challenge = await this.fetchDidCommChallenge(serviceBase, `DIDComm delivery to ${recipientDid} failed`);
            const signature = this.internals.cipher.signHash(this.internals.cipher.hashMessage(challenge), keypair.privateJwk);
            const response = await fetch(`${serviceBase}/api/v1/deliver`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ did: senderDid, challenge, signature, endpoint: deliveryUri, message: envelope }),
            });
            if (!response.ok) {
                // The status alone cannot tell a missing Tor proxy from a recipient
                // that rejected the envelope -- the service says which in the body,
                // so carry it through instead of discarding it.
                const detail = await response.json().then(body => body?.error).catch(() => undefined);
                const suffix = detail ? ` (${detail})` : '';
                throw new KeymasterError(`DIDComm delivery to ${recipientDid} failed: ${response.status}${suffix}`);
            }
            const data = await response.json();
            ids.push(...(data.ids || []));
        }
        return ids;
    }

    // A mediator named by a recipient's service, which must be reachable directly.
    private async resolveMediator(mediatorDid: string, recipientDid: string): Promise<{ uri: string; routing: { kid: string; publicJwk: OkpJwkPublic } }> {
        const endpoint = await this.resolveDidCommEndpoint(mediatorDid);
        if (!endpoint || endpoint.routingKeys.length > 0 || endpoint.uri.startsWith('did:')) {
            throw new KeymasterError(`mediator ${mediatorDid} for ${recipientDid} has no direct DIDCommMessaging endpoint`);
        }
        return { uri: endpoint.uri, routing: await this.resolveRoutingKey(mediatorDid) };
    }

    // Fetch queued messages from this identity's own mailbox (proving DID control
    // with a signed challenge), unpack them, and acknowledge (remove) what unpacked.
    // `ack` defaults to true so existing callers keep the retrieve-and-delete
    // behaviour. Pass ack: false to leave messages in the mailbox and remove
    // them later with ackDidComm(), once they have actually been stored.
    async receiveDidComm(
        options: { name?: string; endpoint?: string; ack?: boolean } = {}
    ): Promise<DidCommReceivedMessage[]> {
        const { name } = options;
        const id = await this.keymaster.fetchIdInfo(name);
        // Read our own mailbox through the local gateway, not our published public
        // endpoint (which may be an unreachable `.onion`). --endpoint still overrides.
        const base = this.didcommGatewayBase(options.endpoint);
        if (!options.endpoint) {
            await this.internals.requireNodeCapability('didcomm', 'DIDComm messaging');
        }
        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new KeymasterError('unable to resolve signing key');
        }

        const sign = async (): Promise<{ challenge: string; signature: string }> => {
            const challenge = await this.fetchDidCommChallenge(base, 'DIDComm receive failed');
            const signature = this.internals.cipher.signHash(this.internals.cipher.hashMessage(challenge), keypair.privateJwk);
            return { challenge, signature };
        };

        const auth = await sign();
        const fetchResponse = await fetch(`${base}/api/v1/messages/fetch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ did: id.did, ...auth }),
        });
        if (!fetchResponse.ok) {
            throw new KeymasterError(`DIDComm fetch failed: ${fetchResponse.status}`);
        }
        const { messages } = await fetchResponse.json();

        const results: DidCommReceivedMessage[] = [];
        const handled: string[] = [];
        for (const entry of messages || []) {
            try {
                // The id travels with the result so a caller that defers the ack
                // can name the messages it has stored.
                const unpacked = await this.keymaster.unpackDidComm(entry.message, { name });
                results.push({ ...unpacked, id: entry.id });
                // A token message stays until redeemed: it may be the only copy of the
                // value. Only an explicit ackDidComm of its id removes it.
                if (!isCashuTokenMessage(unpacked.message)) {
                    handled.push(entry.id);
                }
            }
            catch {
                // Leave messages we can't unpack on the server for inspection/retry.
            }
        }

        if (handled.length > 0 && options.ack !== false) {
            const ackAuth = await sign();
            await fetch(`${base}/api/v1/messages/remove`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ did: id.did, ...ackAuth, ids: handled }),
            });
        }

        return results;
    }

    // Acknowledge (delete) mailbox messages by id. Split out from receiveDidComm
    // so that "I decrypted it" and "I stored it" can be separate decisions; the
    // server-side TTL remains the backstop for anything never acknowledged.
    async ackDidComm(
        ids: string[],
        options: { name?: string; endpoint?: string } = {}
    ): Promise<number> {
        if (!Array.isArray(ids)) {
            throw new InvalidParameterError('ids');
        }

        if (ids.length === 0) {
            return 0;
        }

        const { name } = options;
        const id = await this.keymaster.fetchIdInfo(name);
        const base = this.didcommGatewayBase(options.endpoint);
        if (!options.endpoint) {
            await this.internals.requireNodeCapability('didcomm', 'DIDComm messaging');
        }
        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new KeymasterError('unable to resolve signing key');
        }

        const challenge = await this.fetchDidCommChallenge(base, 'DIDComm ack failed');
        const signature = this.internals.cipher.signHash(this.internals.cipher.hashMessage(challenge), keypair.privateJwk);

        const response = await fetch(`${base}/api/v1/messages/remove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ did: id.did, challenge, signature, ids }),
        });

        if (!response.ok) {
            throw new KeymasterError(`DIDComm ack failed: ${response.status}`);
        }

        // Report what the relay actually removed. Requested ids may be
        // duplicated, already acknowledged, or expired, so the count we asked
        // for is not the count that went away.
        const { removed } = await response.json();
        return removed ?? 0;
    }

    // Mediator role: fetch Forward messages addressed to this identity, unpack
    // each (anoncrypt to our key agreement key), and relay the inner envelope
    // back to the relay so it is stored for the final recipient (`next`).
    async mediateDidComm(
        options: { name?: string; endpoint?: string } = {}
    ): Promise<{ relayed: number; skipped: number }> {
        const { name } = options;
        const id = await this.keymaster.fetchIdInfo(name);
        // Mediators read their own mailbox through the local gateway too. --endpoint overrides.
        const base = this.didcommGatewayBase(options.endpoint);
        if (!options.endpoint) {
            await this.internals.requireNodeCapability('didcomm', 'DIDComm messaging');
        }
        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new KeymasterError('unable to resolve signing key');
        }
        const ka = await this.keymaster.fetchDidCommKeyPair(name);
        const ownDoc = await this.keymaster.resolveDID(id.did);
        const ownKa = this.resolveKeyAgreement(ownDoc);

        const sign = async (): Promise<{ challenge: string; signature: string }> => {
            const challenge = await this.fetchDidCommChallenge(base, 'mediator fetch failed');
            return { challenge, signature: this.internals.cipher.signHash(this.internals.cipher.hashMessage(challenge), keypair.privateJwk) };
        };

        const fetchResponse = await fetch(`${base}/api/v1/messages/fetch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ did: id.did, ...(await sign()) }),
        });
        if (!fetchResponse.ok) {
            throw new KeymasterError(`mediator fetch failed: ${fetchResponse.status}`);
        }
        const { messages } = await fetchResponse.json();

        let relayed = 0;
        let skipped = 0;
        const handled: string[] = [];
        for (const entry of messages || []) {
            try {
                const { plaintext } = unpackEncrypted(entry.message, { kid: ownKa.kid, privateJwk: ka.privateJwk });
                const { forwardedMessage } = parseForward(new TextDecoder().decode(plaintext));
                const post = await fetch(`${base}/api/v1/messages`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/didcomm-encrypted+json' },
                    body: forwardedMessage,
                });
                if (post.ok) {
                    relayed += 1;
                    handled.push(entry.id);
                }
                else {
                    skipped += 1;
                }
            }
            catch {
                skipped += 1;
            }
        }

        if (handled.length > 0) {
            await fetch(`${base}/api/v1/messages/remove`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ did: id.did, ...(await sign()), ids: handled }),
            });
        }

        return { relayed, skipped };
    }

    async requireDidCommRoute(recipient: string, name?: string): Promise<void> {
        this.didcommGatewayBase();
        await this.internals.requireNodeCapability('didcomm', 'DIDComm messaging');
        const endpoint = await this.resolveDidCommEndpoint(recipient);
        if (!endpoint) {
            throw new KeymasterError(`recipient ${recipient} has no DIDCommMessaging endpoint`);
        }
        this.resolveKeyAgreement(await this.resolveDidForDidComm(recipient));
        if (endpoint.routingKeys.length > 0) {
            await this.resolveRoutingKey(endpoint.routingKeys[0]);
        }
        else if (endpoint.uri.startsWith('did:')) {
            await this.resolveMediator(endpoint.uri, recipient);
        }
        const own = await this.keymaster.fetchIdInfo(name);
        this.resolveKeyAgreement(await this.keymaster.resolveDID(own.did));
    }
}
