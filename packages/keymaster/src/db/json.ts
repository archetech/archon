import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { StoredWallet } from '../types.js';
import { AbstractBase } from './abstract-base.js';
import OwnedLog from './owned-log.js';

export default class WalletJson extends AbstractBase {
    private readonly dataFolder: string;
    walletName: string;
    readonly owned: OwnedLog;

    constructor(walletFileName = 'wallet.json', dataFolder = 'data') {
        super();
        this.dataFolder = dataFolder;
        this.walletName = `${dataFolder}/${walletFileName}`;
        this.owned = new OwnedLog(`${this.walletName}.owned`);
    }

    async saveWallet(wallet: StoredWallet, overwrite: boolean = false): Promise<boolean> {
        if (fs.existsSync(this.walletName) && !overwrite) {
            return false;
        }

        if (!fs.existsSync(this.dataFolder)) {
            fs.mkdirSync(this.dataFolder, { recursive: true });
        }

        this.writeAtomically(JSON.stringify(wallet, null, 4));
        return true;
    }

    // Writes a temporary file beside the wallet and renames it over the wallet,
    // so a crash or a full disk leaves either the old wallet or the new one,
    // never a truncated file. The temporary file is created with mode 0600 so
    // the wallet is never readable by others, and is flushed before the rename.
    // The directory is flushed after it, so the new name survives a power loss.
    private writeAtomically(contents: string): void {
        const tmpName = `${this.walletName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        let fd: number | null = null;

        try {
            fd = fs.openSync(tmpName, 'wx', 0o600);
            fs.writeFileSync(fd, contents);
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fd = null;
            fs.renameSync(tmpName, this.walletName);
        } catch (error) {
            if (fd !== null) {
                try { fs.closeSync(fd); } catch { /* the write already failed */ }
            }
            try { fs.unlinkSync(tmpName); } catch { /* it may not exist */ }
            throw error;
        }

        syncDirectory(path.dirname(this.walletName));
    }

    async loadWallet(): Promise<StoredWallet | null> {
        if (!fs.existsSync(this.walletName)) {
            return null;
        }

        const walletJson = fs.readFileSync(this.walletName, 'utf-8');
        return JSON.parse(walletJson);
    }
}

// Windows cannot open a directory for fsync, and NTFS records a rename
// without it.
function syncDirectory(dir: string): void {
    if (process.platform === 'win32') {
        return;
    }

    const fd = fs.openSync(dir, 'r');
    try {
        fs.fsyncSync(fd);
    } finally {
        fs.closeSync(fd);
    }
}
