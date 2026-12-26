import { OwnedStore, StoredWallet, WalletBase } from '../types.js';
import { AbstractBase } from './abstract-base.js';

export default class WalletCache extends AbstractBase {
    private baseWallet: WalletBase;
    private cachedWallet: StoredWallet;
    // The entries are not cached: each read and write goes to the wrapped backend.
    readonly owned?: OwnedStore;

    constructor(baseWallet: WalletBase) {
        super();
        this.baseWallet = baseWallet;
        this.cachedWallet = null;
        this.owned = baseWallet.owned;
    }

    async saveWallet(wallet: StoredWallet, overwrite: boolean = false): Promise<boolean> {
        // Cached only once the store holds it, so the cache never shows a
        // wallet that a failed or refused save did not write.
        const saved = await this.baseWallet.saveWallet(wallet, overwrite);
        if (saved) {
            this.cachedWallet = wallet;
        }
        return saved;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        if (!this.cachedWallet) {
            this.cachedWallet = await this.baseWallet.loadWallet();
        }

        return this.cachedWallet;
    }
}
