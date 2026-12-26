import type { OwnedStore, StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import OwnedIndexedDB from './owned-indexeddb.js';

// The wallet is kept in chrome.storage.local under `walletName`, and its owned-asset
// entries in the IndexedDB database `<walletName>.owned`. Where IndexedDB is
// missing there is no store, and the wallet keeps its lists (version 2).
export default class WalletChrome extends AbstractBase {
    walletName: string;
    readonly owned?: OwnedStore;

    constructor(walletName: string = 'archon-keymaster') {
        super();
        this.walletName = walletName;
        if (typeof globalThis.indexedDB !== 'undefined') {
            this.owned = new OwnedIndexedDB(`${walletName}.owned`);
        }
    }

    async saveWallet(wallet: StoredWallet, overwrite: boolean = false): Promise<boolean> {
        if (!overwrite) {
            const res = await chrome.storage.local.get([this.walletName]);
            if (res[this.walletName]) {
                return false;
            }
        }

        await chrome.storage.local.set({ [this.walletName]: JSON.stringify(wallet) });
        return true;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        const res = await chrome.storage.local.get([this.walletName]);
        const stored = res[this.walletName];

        // @types/chrome >= 0.2 types this as `unknown` rather than `any`, which
        // is the honest description: extension storage is shared with the rest
        // of the extension, so nothing guarantees the value is the JSON string
        // saveWallet() wrote. Narrow rather than assert, and treat anything
        // else as an absent wallet.
        if (typeof stored !== 'string') {
            return null;
        }

        return JSON.parse(stored);
    }
}
