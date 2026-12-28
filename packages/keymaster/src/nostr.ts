import { v2 } from 'nostr-tools/nip44';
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
    constructor(private readonly keymaster: Keymaster, private readonly internals: NostrInternals) { }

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
        const id = await this.keymaster.fetchIdInfo(name, wallet);

        if (typeof id.nostr?.nsec === 'string' && id.nostr.nsec) {
            return this.internals.cipher.nsecToJwk(id.nostr.nsec);
        }

        const keypair = await this.keymaster.fetchKeyPair(name);
        if (!keypair) {
            throw new InvalidParameterError('id');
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

    private async scopedPair(did: string, pubkey: string): Promise<EcdsaJwkPair> {
        if (typeof did !== 'string' || !did.startsWith('did:') ||
            (await this.keymaster.fetchIdInfo(did)).did !== did) {
            throw new InvalidParameterError('did');
        }
        const pair = await this.fetchNostrKeyPair(did);
        if (this.internals.cipher.jwkToNostr(pair.publicJwk).pubkey !== pubkey) {
            throw new InvalidParameterError('pubkey');
        }
        return pair;
    }

    private async nip44(decrypt: boolean, did: string, pubkey: string, peer: string, data: string): Promise<string> {
        try {
            if (typeof peer !== 'string' || !/^[a-f0-9]{64}$/.test(peer) ||
                typeof data !== 'string' || !data || data.length > 90000 ||
                (!decrypt && new TextEncoder().encode(data).length > 65535) ||
                (decrypt && (!data.startsWith('A') || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)))) {
                throw new InvalidParameterError('nip44');
            }
            const pair = await this.scopedPair(did, pubkey);
            const secret = base64url.baseDecode(pair.privateJwk.d);
            try {
                const key = v2.utils.getConversationKey(secret, peer);
                try {
                    const result = decrypt ? v2.decrypt(data, key) : v2.encrypt(data, key);
                    if (decrypt && new TextEncoder().encode(result).length > 65535) {
                        throw new InvalidParameterError('nip44');
                    }
                    return result;
                } finally {
                    key.fill(0);
                }
            } finally {
                secret.fill(0);
            }
        } catch {
            throw new InvalidParameterError('nip44');
        }
    }

    nip44Encrypt(did: string, pubkey: string, peer: string, data: string): Promise<string> {
        return this.nip44(false, did, pubkey, peer, data);
    }

    nip44Decrypt(did: string, pubkey: string, peer: string, data: string): Promise<string> {
        return this.nip44(true, did, pubkey, peer, data);
    }

    async signNostrEvent(event: NostrEvent, scope?: { did: string; pubkey: string }): Promise<NostrEvent> {
        const keypair = scope === undefined
            ? await this.fetchNostrKeyPair()
            : await this.scopedPair(scope.did, scope.pubkey);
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
