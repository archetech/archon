export interface WalletCheckCounts {
    checked: number;
    unresolved: number;
    deleted: number;
    ownedElsewhere?: number;
    ownedMissing?: number;
    ownedUnchecked?: string[];
    ownedIncomplete?: string[];
    ownedStoreIncomplete?: boolean;
    ownedMigrationError?: string;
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
    ownedElsewhere?: number;
    ownedAdded?: number;
    ownedIncomplete?: string[];
}

export interface WalletCheckReport {
    // What to show after a check, and whether to offer the fix. `unresolved`
    // is a warning with nothing the fix can do about it.
    kind: 'ok' | 'unresolved' | 'fix';
    message: string;
}

function joined(items: string[]): string {
    if (items.length <= 1) {
        return items.join('');
    }
    return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// The fix removes DIDs that resolve as deactivated and owned DIDs that another
// DID now controls, adds the assets the node's controller index lists for an
// identity that its owned list lacks, and rebuilds incomplete owned lists. A
// DID that does not resolve may only be unknown to the node for now (it is
// unreachable or has not synced), so it is shown as a reason to wait, never as
// a reason to fix. Neither is an index that could not be read, or a failure to
// move the owned lists into the wallet's store, which the next load retries.
export function describeWalletCheck(counts: WalletCheckCounts): WalletCheckReport {
    const { checked, unresolved, deleted } = counts;
    const elsewhere = counts.ownedElsewhere ?? 0;
    const missing = counts.ownedMissing ?? 0;
    const unchecked = counts.ownedUnchecked?.length ?? 0;
    const incomplete = (counts.ownedIncomplete?.length ?? 0) > 0 || !!counts.ownedStoreIncomplete;

    const actions: string[] = [];
    if (deleted > 0) {
        actions.push('remove the deactivated DIDs');
    }
    if (elsewhere > 0) {
        actions.push('remove the owned DIDs that another DID controls');
    }
    if (missing > 0) {
        actions.push(`add the ${missing} missing assets`);
    }
    if (incomplete) {
        actions.push('rebuild the incomplete lists of owned assets');
    }

    if (actions.length === 0 && unresolved === 0 && unchecked === 0 && counts.ownedMigrationError === undefined) {
        return { kind: 'ok', message: `${checked} DIDs checked, no problems found` };
    }

    const lines = [`${checked} DIDs checked.`];
    if (deleted > 0) {
        lines.push(`${deleted} deactivated DIDs found.`);
    }
    if (elsewhere > 0) {
        lines.push(`${elsewhere} owned DIDs are now controlled by another DID.`);
    }
    if (missing > 0) {
        lines.push(`${missing} assets that the node lists for this wallet's identities are missing from the wallet.`);
    }
    if (incomplete) {
        lines.push(`The wallet's lists of owned assets may be incomplete.`);
    }
    if (unresolved > 0) {
        lines.push(
            `${unresolved} DIDs did not resolve. The node may be unreachable or still syncing. ` +
            `Check again later; fixing the wallet keeps them.`
        );
    }
    if (unchecked > 0) {
        lines.push(
            `The node's list of assets could not be read for ${unchecked} identities, ` +
            `so assets missing from the wallet were not counted for them. Check again later.`
        );
    }
    if (counts.ownedMigrationError !== undefined) {
        lines.push(
            `Moving the owned assets into the wallet's store failed: ${counts.ownedMigrationError}. ` +
            `The wallet keeps working and tries again the next time it loads; fixing the wallet does not repair this.`
        );
    }

    if (actions.length === 0) {
        return { kind: 'unresolved', message: lines.join('\n') };
    }

    return { kind: 'fix', message: `${lines.join('\n')}\n\nFix the wallet? It will ${joined(actions)}.` };
}

export function describeWalletFix(fix: WalletFixCounts): string {
    let message =
        `${fix.idsRemoved} IDs removed\n` +
        `${fix.ownedRemoved} owned DIDs removed\n` +
        `${fix.heldRemoved} held DIDs removed\n` +
        `${fix.aliasesRemoved} aliases removed`;

    if ((fix.ownedElsewhere ?? 0) > 0) {
        message += `\n${fix.ownedElsewhere} of the owned DIDs removed are controlled by another DID`;
    }

    if ((fix.ownedAdded ?? 0) > 0) {
        message += `\n${fix.ownedAdded} owned assets added from the node`;
    }

    const unresolved =
        (fix.idsUnresolved ?? 0) + (fix.ownedUnresolved ?? 0) +
        (fix.heldUnresolved ?? 0) + (fix.aliasesUnresolved ?? 0);

    if (unresolved > 0) {
        message += `\n${unresolved} entries kept because their DIDs did not resolve`;
    }

    if (fix.idsKept && fix.idsKept.length > 0) {
        message += `\nDeactivated IDs kept because they hold Cashu or Lightning state: ${fix.idsKept.join(', ')}`;
    }

    if (fix.ownedIncomplete && fix.ownedIncomplete.length > 0) {
        message +=
            `\nThe node's list of assets could not be read for ${fix.ownedIncomplete.length} identities, ` +
            `so their owned assets may still be incomplete. Fix the wallet again later.`;
    }

    return message;
}
