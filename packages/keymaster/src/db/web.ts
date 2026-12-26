import type { OwnedStore, StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import OwnedIndexedDB from './owned-indexeddb.js';

// The wallet is kept in localStorage under `walletName`, and its owned-asset
// entries in the IndexedDB database `<walletName>.owned`. Where IndexedDB is
// missing there is no store, and the wallet keeps its lists (version 2).
export default class WalletWeb extends AbstractBase {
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
        if (!overwrite && window.localStorage.getItem(this.walletName)) {
            return false;
        }

        window.localStorage.setItem(this.walletName, JSON.stringify(wallet));
        return true;
    }

    async loadWallet(): Promise<StoredWallet | null> {
        const walletJson = window.localStorage.getItem(this.walletName);

        if (walletJson) {
            return JSON.parse(walletJson);
        }

        return null;
    }
}
