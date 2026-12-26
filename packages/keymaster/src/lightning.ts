import { decode as decodeBolt11 } from 'light-bolt11-decoder';
import {
    InvalidParameterError,
    KeymasterError,
    LightningNotConfiguredError,
    LightningStateError,
    LightningUnavailableError,
} from '@didcid/common/errors';
import type {
    DataIntegrityProof,
    DrawbridgeInterface,
    GatekeeperInterface,
} from '@didcid/clients/gatekeeper-types';
import type {
    DecodedLightningInvoice,
    IDInfo,
    LightningBalance,
    LightningConfig,
    LightningInvoice,
    LightningPayment,
    LightningPaymentRecord,
    LightningPaymentStatus,
    WalletFile,
} from '@didcid/keymaster/types';
import type Keymaster from './keymaster.js';

// The keys are the only way to reach the funds, and come from LNbits, so the
// recovery phrase cannot recreate them.
export function hasLightningKeys(idInfo: IDInfo): boolean {
    return Object.keys(idInfo.lightning ?? {}).length > 0;
}

// The private members of the Keymaster that the Lightning code uses.
export interface LightningInternals {
    // The wallet as the Keymaster keeps it, without reading the owned store.
    loadStoredWallet: () => Promise<WalletFile>;
    readonly gatekeeper: GatekeeperInterface;
    mutateWallet(mutator: (wallet: WalletFile) => void | Promise<void>): Promise<void>;
    requireNodeCapability(capability: string, humanName: string): Promise<void>;
}

export class Lightning {
    constructor(private readonly keymaster: Keymaster, private readonly internals: LightningInternals) { }

    // Lightning helpers

    private requireDrawbridge(): DrawbridgeInterface {
        const drawbridge = this.internals.gatekeeper as DrawbridgeInterface;
        if (typeof drawbridge.createLightningWallet !== 'function') {
            throw new LightningUnavailableError('Gateway does not support Lightning');
        }
        return drawbridge;
    }

    private async getLightningConfig(name?: string): Promise<LightningConfig> {
        const drawbridge = this.requireDrawbridge();
        // Single chokepoint for every Lightning network op (balance/invoice/pay/
        // check/zap/publish/addLightning all route through here): fail clearly if
        // the node doesn't offer Lightning, before reporting a missing wallet.
        await this.internals.requireNodeCapability('lightning', 'Lightning');
        const url = drawbridge.url;
        let wallet = await this.internals.loadStoredWallet();
        let idInfo = await this.keymaster.fetchIdInfo(name, wallet);

        if (!idInfo.lightning) {
            throw new LightningNotConfiguredError(`No Lightning wallet configured for ${idInfo.did}`);
        }

        // Migrate old flat format to per-URL dictionary
        if ('walletId' in idInfo.lightning) {
            await this.internals.mutateWallet(async (wallet) => {
                const idInfo = await this.keymaster.fetchIdInfo(name, wallet);
                if (idInfo.lightning && 'walletId' in idInfo.lightning) {
                    idInfo.lightning = { [url]: idInfo.lightning as LightningConfig };
                }
            });
            wallet = await this.internals.loadStoredWallet();
            idInfo = await this.keymaster.fetchIdInfo(name, wallet);
        }

        const config = (idInfo.lightning as Record<string, LightningConfig>)[url];
        if (!config) {
            throw new LightningNotConfiguredError(`No Lightning wallet configured for ${idInfo.did} on ${url}`);
        }
        return config;
    }

    // Lightning methods

    async addLightning(name?: string): Promise<LightningConfig> {
        try {
            return await this.getLightningConfig(name);
        } catch (e: any) {
            if (e.type !== LightningNotConfiguredError.type) throw e;
        }

        const drawbridge = this.requireDrawbridge();
        const url = drawbridge.url;

        let result!: LightningConfig;

        await this.internals.mutateWallet(async (wallet) => {
            const idInfo = await this.keymaster.fetchIdInfo(name, wallet);

            const store = (idInfo.lightning || {}) as Record<string, LightningConfig>;
            const walletName = `archon-${idInfo.did.split(':').pop()?.substring(0, 12)}`;
            const created = await drawbridge.createLightningWallet(walletName);

            store[url] = {
                walletId: created.walletId,
                adminKey: created.adminKey,
                invoiceKey: created.invoiceKey,
            };

            idInfo.lightning = store;
            result = store[url];
        });

        return result;
    }

    // Without force, removes the wallet on this node, once it is known to be empty
    // and unpublished. Force discards every wallet the identity holds and only
    // tries to unpublish, so that removal still works when the node is unreachable.
    async removeLightning(name?: string, force = false): Promise<boolean> {
        // Every step below acts on this DID, whichever identity becomes current.
        const idInfo = await this.keymaster.fetchIdInfo(name);
        const did = idInfo.did;

        if (!hasLightningKeys(idInfo)) {
            return true;
        }

        const forced = force === true;
        let url = '';
        let checked: LightningConfig | undefined;

        if (!forced) {
            let balance: unknown;
            try {
                const drawbridge = this.requireDrawbridge();
                url = drawbridge.url;
                checked = await this.getLightningConfig(did);
                ({ balance } = await drawbridge.getLightningBalance(checked.invoiceKey));
                if (typeof balance !== 'number') {
                    throw new Error('no balance in the reply');
                }
            } catch (error: any) {
                throw new LightningStateError(`the balance could not be read (${error?.error || error?.message || error}); use force to discard the wallet`);
            }
            if (balance !== 0) {
                throw new LightningStateError(`the wallet holds ${balance} sats; use force to discard it`);
            }
        }

        // Before the keys go, or payers would be sent to a wallet nobody can spend from.
        try {
            await this.withdrawLightning(did);
        } catch (error: any) {
            if (!forced) {
                throw new LightningStateError(`the wallet could not be unpublished (${error?.error || error?.message || error}); use force to discard it`);
            }
        }

        await this.internals.mutateWallet(async (wallet) => {
            const current = await this.keymaster.fetchIdInfo(did, wallet);

            if (!checked) {
                delete current.lightning;
                return;
            }

            const store = (current.lightning || {}) as Record<string, LightningConfig>;

            // A wallet added since the check is not the one found to be empty.
            if (store[url] && store[url].adminKey !== checked.adminKey) {
                throw new LightningStateError('the wallet was replaced during removal; try again');
            }

            delete store[url];
            if (Object.keys(store).length === 0) {
                delete current.lightning;
            }
        });
        return true;
    }

    async getLightningBalance(name?: string): Promise<LightningBalance> {
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        return drawbridge.getLightningBalance(config.invoiceKey);
    }

    async createLightningInvoice(amount: number, memo: string = '', name?: string): Promise<LightningInvoice> {
        if (!amount || amount <= 0) {
            throw new InvalidParameterError('amount');
        }
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        return drawbridge.createLightningInvoice(config.invoiceKey, amount, memo);
    }

    async payLightningInvoice(bolt11: string, name?: string): Promise<LightningPayment> {
        if (!bolt11) {
            throw new InvalidParameterError('bolt11');
        }
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        return drawbridge.payLightningInvoice(config.adminKey, bolt11);
    }

    async checkLightningPayment(paymentHash: string, name?: string): Promise<LightningPaymentStatus> {
        if (!paymentHash) {
            throw new InvalidParameterError('paymentHash');
        }
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        const data = await drawbridge.checkLightningPayment(config.invoiceKey, paymentHash);
        return {
            paid: data.paid,
            status: data.status,
            preimage: data.preimage,
            paymentHash,
        };
    }

    async decodeLightningInvoice(bolt11: string): Promise<DecodedLightningInvoice> {
        if (!bolt11) {
            throw new InvalidParameterError('bolt11');
        }

        const decoded = decodeBolt11(bolt11);
        const info: DecodedLightningInvoice = {};

        let timestamp: number | undefined;

        for (const section of decoded.sections) {
            switch (section.name) {
            case 'amount':
                info.amount = `${parseInt(section.value) / 1000} sats`;
                break;
            case 'description':
                info.description = section.value;
                break;
            case 'timestamp':
                timestamp = section.value;
                info.created = new Date(section.value * 1000).toISOString();
                break;
            case 'expiry':
                info.expiry = `${section.value} seconds`;
                break;
            case 'payment_hash':
                info.payment_hash = section.value;
                break;
            case 'coin_network':
                info.network = section.value?.bech32;
                break;
            }
        }

        if (timestamp !== undefined && decoded.expiry !== undefined) {
            info.expires = new Date((timestamp + decoded.expiry) * 1000).toISOString();
        }

        return info;
    }

    async publishLightning(name?: string): Promise<boolean> {
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        const id = await this.keymaster.fetchIdInfo(name);
        const did = id.did;

        // Register invoiceKey on Drawbridge using DID suffix as key
        const didSuffix = did.split(':').pop()!;
        const proof = await this.publicationProof(did, { service: 'Lightning', action: 'publish', did, invoiceKey: config.invoiceKey });
        const result = await drawbridge.publishLightning(didSuffix, config.invoiceKey, proof);

        // Add service endpoint to DID document
        const doc = await this.keymaster.resolveDID(did);
        const services = doc.didDocument?.service || [];
        const serviceId = `${did}#lightning`;

        // Remove existing lightning service if present
        const filtered = services.filter(s => s.id !== serviceId);

        const publicHost = result.publicHost || drawbridge.url;
        filtered.push({
            id: serviceId,
            type: 'Lightning',
            serviceEndpoint: `${publicHost}/invoice/${didSuffix}`,
        });

        doc.didDocument!.service = filtered;
        if (!await this.keymaster.updateDID(did, doc)) {
            throw new KeymasterError('the DID update was rejected');
        }

        return true;
    }

    // Shows the Lightning mediator that the caller controls the DID it
    // publishes or unpublishes: an authentication proof by the DID's key over
    // the action, the full DID and, to publish, the invoice key. The mediator
    // rebuilds the same document and accepts the proof for five minutes after
    // `created`. tests/fixtures/lightning-publication-vectors.json fixes the
    // format for both Keymaster ports.
    private async publicationProof(did: string, publication: Record<string, string>): Promise<DataIntegrityProof> {
        const signed = await this.keymaster.addProof(publication, did, 'authentication');
        const proofs = Array.isArray(signed.proof) ? signed.proof : [signed.proof];
        const proof = proofs.find(p => p.type === 'DataIntegrityProof' && p.cryptosuite === 'archon-ecdsa-secp256k1-jcs-2026');

        if (!proof) {
            throw new KeymasterError('no authentication proof for the DID');
        }

        return proof as DataIntegrityProof;
    }

    async unpublishLightning(name?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(name);
        await this.withdrawLightning(id.did);
        return true;
    }

    // Takes the DID out of the node's directory and its #lightning service out of
    // the DID document. Needs no Lightning keys, so it can be retried after they go.
    private async withdrawLightning(did: string): Promise<void> {
        const drawbridge = this.requireDrawbridge();

        // Unregister from Drawbridge using DID suffix as key. A deactivated DID
        // has no key to sign with; the mediator accepts its full DID instead,
        // once the DID's confirmed document is deactivated. The choice follows
        // the confirmed document, as the mediator's check does: while a
        // revocation waits to be confirmed, the proof is signed with the
        // confirmed key.
        const didSuffix = did.split(':').pop()!;
        const confirmed = await this.keymaster.resolveDID(did, { confirm: true });
        const authority = confirmed.didDocumentMetadata?.deactivated
            ? { deactivated: did }
            : { proof: await this.publicationProof(did, { service: 'Lightning', action: 'unpublish', did }) };
        if (!await drawbridge.unpublishLightning(didSuffix, authority)) {
            throw new KeymasterError('Drawbridge did not unpublish the DID');
        }

        // Remove service endpoint from DID document
        const doc = await this.keymaster.resolveDID(did);
        const services = doc.didDocument?.service || [];
        const serviceId = `${did}#lightning`;
        const filtered = services.filter(s => s.id !== serviceId);

        if (filtered.length === services.length) {
            return;
        }

        if (filtered.length > 0) {
            doc.didDocument!.service = filtered;
        } else {
            delete doc.didDocument!.service;
        }

        if (!await this.keymaster.updateDID(did, doc)) {
            throw new KeymasterError('the DID update was rejected');
        }
    }

    async zapLightning(id: string, amount: number, memo?: string, name?: string): Promise<LightningPayment> {
        if (!id) {
            throw new InvalidParameterError('did');
        }

        if (!amount || amount <= 0) {
            throw new InvalidParameterError('amount');
        }

        const isLud16 = id.includes('@') && !id.startsWith('did:');
        let recipient: string;

        if (isLud16) {
            recipient = id;
        } else {
            const did = await this.keymaster.lookupDID(id);
            if (!did) {
                throw new InvalidParameterError('did');
            }
            recipient = did;
        }

        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        return drawbridge.zapLightning(config.adminKey, recipient, amount, memo);
    }

    async getLightningPayments(name?: string): Promise<LightningPaymentRecord[]> {
        const drawbridge = this.requireDrawbridge();
        const config = await this.getLightningConfig(name);
        return drawbridge.getLightningPayments(config.adminKey);
    }
}
