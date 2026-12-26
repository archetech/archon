
import type { StoredWallet, WalletBase } from '../types.js';

export abstract class AbstractBase implements WalletBase {
    private _lock: Promise<void> = Promise.resolve();

    abstract saveWallet(wallet: StoredWallet, overwrite?: boolean): Promise<boolean>;
    abstract loadWallet(): Promise<StoredWallet | null>;

    async updateWallet(
        mutator: (wallet: StoredWallet) => void | Promise<void>
    ): Promise<void> {
        const run = async () => {
            const loaded = await this.loadWallet();
            if (!loaded) {
                throw new Error('updateWallet: no wallet found to update');
            }
            // The mutator changes a copy, so a mutator that throws or a save
            // that fails leaves a cached wallet (WalletCache) as it was.
            const before = JSON.stringify(loaded);
            const wallet: StoredWallet = JSON.parse(before);
            await mutator(wallet);
            const after = JSON.stringify(wallet);

            if (before === after) {
                return;
            }

            await this.saveWallet(wallet, true);
        };

        const chained = this._lock.then(run, run);
        this._lock = chained.catch(() => {});
        return chained;
    }
}
