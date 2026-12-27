import { describe, expect, it } from 'vitest';
import { describeWalletCheck, describeWalletFix } from '../../../../packages/wallet-ui/src/utils/walletCheck';

// What the wallets and the standalone clients show after Check. The fix is
// offered for what it can change: deactivated DIDs, owned DIDs another DID
// controls, assets missing from the owned lists and incomplete lists. DIDs that
// do not resolve, an index that could not be read and a failed move into the
// owned store are reasons to wait.

describe('describeWalletCheck', () => {
    it('reports no problems', () => {
        expect(describeWalletCheck({ checked: 4, unresolved: 0, deleted: 0 })).toStrictEqual({
            kind: 'ok',
            message: '4 DIDs checked, no problems found',
        });
    });

    it('reports no problems for a full report with nothing to fix', () => {
        expect(describeWalletCheck({
            checked: 4, unresolved: 0, deleted: 0, ownedElsewhere: 0, ownedMissing: 0,
            ownedUnchecked: [], ownedIncomplete: [], ownedStoreIncomplete: false,
        }).kind).toBe('ok');
    });

    it('does not offer the fix when DIDs only fail to resolve', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 3, deleted: 0 });

        expect(report.kind).toBe('unresolved');
        expect(report.message).toContain('3 DIDs did not resolve');
        expect(report.message).toContain('Check again later');
        expect(report.message).not.toMatch(/remove|fix the wallet\?/i);
    });

    it('offers the fix when DIDs are deactivated', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 0, deleted: 2 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain('2 deactivated DIDs found');
        expect(report.message).toContain('Fix the wallet? It will remove the deactivated DIDs.');
        expect(report.message).not.toContain('did not resolve');
    });

    it('says that unresolved DIDs are kept when it offers the fix', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 1, deleted: 2 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain('1 DIDs did not resolve');
        expect(report.message).toContain('fixing the wallet keeps them');
    });

    it('offers the fix for assets missing from the owned lists', () => {
        const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 0, ownedMissing: 2 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain("2 assets that the node lists for this wallet's identities are missing from the wallet.");
        expect(report.message).toContain('It will add the 2 missing assets.');
    });

    it('offers the fix for owned DIDs controlled by another DID', () => {
        const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 0, ownedElsewhere: 1 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain('1 owned DIDs are now controlled by another DID.');
        expect(report.message).toContain('It will remove the owned DIDs that another DID controls.');
    });

    it('offers the fix for incomplete owned lists', () => {
        for (const counts of [{ ownedIncomplete: ['did:cid:bob'] }, { ownedStoreIncomplete: true }]) {
            const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 0, ...counts });

            expect(report.kind).toBe('fix');
            expect(report.message).toContain('may be incomplete');
            expect(report.message).toContain('It will rebuild the incomplete lists of owned assets.');
        }
    });

    it('lists every change the fix will make', () => {
        const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 1, ownedElsewhere: 1, ownedMissing: 2 });

        expect(report.message).toContain(
            'It will remove the deactivated DIDs, remove the owned DIDs that another DID controls and add the 2 missing assets.'
        );
    });

    it('does not offer the fix when only an index could not be read', () => {
        const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 0, ownedUnchecked: ['did:cid:bob'] });

        expect(report.kind).toBe('unresolved');
        expect(report.message).toContain('could not be read for 1 identities');
    });

    it('shows a failed move into the owned store without offering the fix for it', () => {
        const report = describeWalletCheck({ checked: 3, unresolved: 0, deleted: 0, ownedMigrationError: 'quota exceeded' });

        expect(report.kind).toBe('unresolved');
        expect(report.message).toContain('quota exceeded');
        expect(report.message).toContain('tries again the next time it loads');
        expect(report.message).toContain('fixing the wallet does not repair this');
    });
});

describe('describeWalletFix', () => {
    const removed = { idsRemoved: 1, ownedRemoved: 0, heldRemoved: 2, aliasesRemoved: 1 };

    it('lists what was removed', () => {
        expect(describeWalletFix({
            ...removed, idsUnresolved: 0, ownedUnresolved: 0, heldUnresolved: 0, aliasesUnresolved: 0,
            ownedElsewhere: 0, ownedAdded: 0,
        })).toBe('1 IDs removed\n0 owned DIDs removed\n2 held DIDs removed\n1 aliases removed');
    });

    it('reports entries kept because they did not resolve', () => {
        const message = describeWalletFix({
            ...removed, idsUnresolved: 1, ownedUnresolved: 0, heldUnresolved: 1, aliasesUnresolved: 1,
        });

        expect(message).toContain('3 entries kept because their DIDs did not resolve');
    });

    it('names deactivated identities kept for their Cashu or Lightning state', () => {
        const message = describeWalletFix({ ...removed, idsKept: ['Alice'] });

        expect(message).toContain('Deactivated IDs kept because they hold Cashu or Lightning state: Alice');
    });

    it('reports owned assets added and removed', () => {
        const message = describeWalletFix({ ...removed, ownedRemoved: 1, ownedElsewhere: 1, ownedAdded: 2 });

        expect(message).toContain('1 of the owned DIDs removed are controlled by another DID');
        expect(message).toContain('2 owned assets added from the node');
    });

    it('says when owned lists may still be incomplete', () => {
        const message = describeWalletFix({ ...removed, ownedIncomplete: ['did:cid:bob'] });

        expect(message).toContain('could not be read for 1 identities, so their owned assets may still be incomplete');
    });
});
