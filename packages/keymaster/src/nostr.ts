import * as nip44 from './nip44.js';
import { base64url } from 'multiformats/bases/base64';
import { InvalidParameterError } from '@didcid/common/errors';
import type {
    NostrEvent,
    NostrKeys,
    WalletFile,
} from '@didcid/keymaster/types';
import type {
    Cipher,
    EcdsaJwkPair,
} from '@didcid/cipher/types';
import type Keymaster from './keymaster.js';

// The private members of the Keymaster that the Nostr code uses.
export interface NostrInternals {
    // The wallet as the Keymaster keeps it, without reading the owned store.
    loadStoredWallet: () => Promise<WalletFile>;
    readonly cipher: Cipher;
    mutateWallet(mutator: (wallet: WalletFile) => void | Promise<void>): Promise<void>;
}

export class Nostr {
    constructor(
        private readonly keymaster: Keymaster,
        private readonly internals: NostrInternals,
        private readonly scope?: { did: string; pubkey: string },
    ) { }

    // Retain only the public binding across calls. A changed wallet key must
    // invalidate the signer before it signs, encrypts or releases plaintext.
    bindIdentity(did: string, pubkey: string) {
        if (typeof did !== 'string' || !did.startsWith('did:') ||
            typeof pubkey !== 'string' || !/^[0-9a-f]{64}$/.test(pubkey)) {
            throw new InvalidParameterError('Nostr identity');
        }
        const bound = new Nostr(this.keymaster, this.internals, { did, pubkey });
        return Object.freeze({
            pubkey,
            sign: (event: NostrEvent) => bound.signNostrEvent(event),
            encrypt: (peer: string, plaintext: string) => bound.nip44Encrypt(peer, plaintext, did),
            decrypt: (peer: string, ciphertext: string) => bound.nip44Decrypt(peer, ciphertext, did),
        });
    }

    private async storeNostrNsec(nsec: string, name?: string): Promise<void> {
        await this.internals.mutateWallet(async (wallet) => {
            const id = await this.keymaster.fetchIdInfo(name, wallet);
            id.nostr = {
                ...id.nostr,
                nsec,
            };
        });
    }

    private async removeStoredNostr(name?: string): Promise<void> {
        await this.internals.mutateWallet(async (wallet) => {
            const id = await this.keymaster.fetchIdInfo(name, wallet);
            delete id.nostr;
        });
    }

    private async fetchNostrKeyPair(name?: string): Promise<EcdsaJwkPair> {
        const wallet = await this.internals.loadStoredWallet();
        const identity = this.scope?.did ?? name;
        const id = await this.keymaster.fetchIdInfo(identity, wallet);
        if (this.scope && id.did !== this.scope.did) {
            throw new InvalidParameterError('did');
        }
        const keypair = typeof id.nostr?.nsec === 'string' && id.nostr.nsec
            ? this.internals.cipher.nsecToJwk(id.nostr.nsec)
            : await this.keymaster.fetchKeyPair(identity);
        if (!keypair) {
            throw new InvalidParameterError('id');
        }
        if (this.scope && this.internals.cipher.jwkToNostr(keypair.publicJwk).pubkey !== this.scope.pubkey) {
            throw new InvalidParameterError('pubkey');
        }
        return keypair;
    }

    async addNostr(name?: string): Promise<NostrKeys> {
        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new InvalidParameterError('id');
        }
        const nostr = this.internals.cipher.jwkToNostr(keypair.publicJwk);
        const nsec = this.internals.cipher.jwkToNsec(keypair.privateJwk);
        const id = await this.keymaster.fetchIdInfo(name);
        await this.keymaster.mergeData(id.did, { nostr });
        await this.storeNostrNsec(nsec, name);
        return nostr;
    }

    async importNostr(nsec: string, name?: string): Promise<NostrKeys> {
        if (!nsec || typeof nsec !== 'string') {
            throw new InvalidParameterError('nsec');
        }

        let keypair: EcdsaJwkPair;
        try {
            keypair = this.internals.cipher.nsecToJwk(nsec);
        }
        catch {
            throw new InvalidParameterError('nsec');
        }

        const nostr = this.internals.cipher.jwkToNostr(keypair.publicJwk);
        const id = await this.keymaster.fetchIdInfo(name);
        await this.keymaster.mergeData(id.did, { nostr });
        await this.storeNostrNsec(nsec, name);
        return nostr;
    }

    async removeNostr(name?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(name);
        const removed = await this.keymaster.mergeData(id.did, { nostr: null });
        await this.removeStoredNostr(name);
        return removed;
    }

    async exportNsec(name?: string): Promise<string> {
        const wallet = await this.internals.loadStoredWallet();
        const id = await this.keymaster.fetchIdInfo(name, wallet);

        if (typeof id.nostr?.nsec === 'string' && id.nostr.nsec) {
            return id.nostr.nsec;
        }

        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new InvalidParameterError('id');
        }

        return this.internals.cipher.jwkToNsec(keypair.privateJwk);
    }

    private async conversationKey(peer: string, name?: string): Promise<Uint8Array> {
        if (name !== undefined && (typeof name !== 'string' || !name)) {
            throw new InvalidParameterError('id');
        }
        const pair = await this.fetchNostrKeyPair(name);
        const secret = base64url.baseDecode(pair.privateJwk.d);
        try {
            return nip44.conversationKey(secret, peer);
        } finally {
            secret.fill(0);
        }
    }

    async nip44Encrypt(peer: string, plaintext: string, name?: string): Promise<string> {
        const key = await this.conversationKey(peer, name);
        try {
            return nip44.encrypt(key, plaintext);
        } finally {
            key.fill(0);
        }
    }

    async nip44Decrypt(peer: string, ciphertext: string, name?: string): Promise<string> {
        const key = await this.conversationKey(peer, name);
        try {
            return nip44.decrypt(key, ciphertext);
        } finally {
            key.fill(0);
        }
    }

    async signNostrEvent(event: NostrEvent): Promise<NostrEvent> {
        const keypair = await this.fetchNostrKeyPair();
        const nostr = this.internals.cipher.jwkToNostr(keypair.publicJwk);
        const serialized = JSON.stringify([
            0,
            nostr.pubkey,
            event.created_at,
            event.kind,
            event.tags,
            event.content,
        ]);
        const id = this.internals.cipher.hashMessage(serialized);
        const sig = this.internals.cipher.signSchnorr(id, keypair.privateJwk);
        return {
            ...event,
            id,
            pubkey: nostr.pubkey,
            sig,
        };
    }
}
