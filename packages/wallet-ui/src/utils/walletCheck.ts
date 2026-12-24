export interface WalletCheckCounts {
    checked: number;
    unresolved: number;
    deleted: number;
}

export interface WalletFixCounts {
    idsRemoved: number;
    ownedRemoved: number;
    heldRemoved: number;
    aliasesRemoved: number;
    idsUnresolved?: number;
    ownedUnresolved?: number;
    heldUnresolved?: number;
    aliasesUnresolved?: number;
    idsKept?: string[];
}

export interface WalletCheckReport {
    // What to show after a check, and whether to offer the fix.
    kind: 'ok' | 'unresolved' | 'fix';
    message: string;
}

// The fix removes only DIDs that resolve as deactivated. A DID that does not
// resolve may only be unknown to the node for now (it is unreachable or has
// not synced), so it is shown as a reason to wait, never as a reason to fix.
export function describeWalletCheck({ checked, unresolved, deleted }: WalletCheckCounts): WalletCheckReport {
    if (unresolved === 0 && deleted === 0) {
        return { kind: 'ok', message: `${checked} DIDs checked, no problems found` };
    }

    const wait =
        `${unresolved} DIDs did not resolve. The node may be unreachable or still syncing. ` +
        `Check again later; fixing the wallet keeps them.`;

    if (deleted === 0) {
        return { kind: 'unresolved', message: `${checked} DIDs checked.\n${wait}` };
    }

    let message = `${checked} DIDs checked.\n${deleted} deactivated DIDs found.\n`;
    if (unresolved > 0) {
        message += `${wait}\n`;
    }
    message += `\nRemove the deactivated DIDs from the wallet?`;

    return { kind: 'fix', message };
}

export function describeWalletFix(fix: WalletFixCounts): string {
    let message =
        `${fix.idsRemoved} IDs removed\n` +
        `${fix.ownedRemoved} owned DIDs removed\n` +
        `${fix.heldRemoved} held DIDs removed\n` +
        `${fix.aliasesRemoved} aliases removed`;

    const unresolved =
        (fix.idsUnresolved ?? 0) + (fix.ownedUnresolved ?? 0) +
        (fix.heldUnresolved ?? 0) + (fix.aliasesUnresolved ?? 0);

    if (unresolved > 0) {
        message += `\n${unresolved} entries kept because their DIDs did not resolve`;
    }

    if (fix.idsKept && fix.idsKept.length > 0) {
        message += `\nDeactivated IDs kept because they hold Cashu or Lightning state: ${fix.idsKept.join(', ')}`;
    }

    return message;
}
