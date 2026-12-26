import { WalletFile, WalletEncFile } from "../types.js";

// Version 3 is a wallet whose owned lists are kept in an owned store; it is
// otherwise the same as version 2.
function supportedVersion(version: unknown): boolean {
    return version === 1 || version === 2 || version === 3;
}

export function isWalletEncFile(obj: any): obj is WalletEncFile {
    return !!obj && supportedVersion(obj.version) && typeof obj.enc === 'string' && obj.seed?.mnemonicEnc;
}

export function isWalletFile(obj: any): obj is WalletFile {
    return !!obj && supportedVersion(obj.version) && obj.seed?.mnemonicEnc && !('enc' in obj);
}
