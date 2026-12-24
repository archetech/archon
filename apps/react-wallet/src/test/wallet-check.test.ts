import { describe, expect, it } from 'vitest';
import { describeWalletCheck, describeWalletFix } from '../../../../packages/wallet-ui/src/utils/walletCheck';

// What the wallets show after Check, shared by the web wallet and the browser
// extension. Fixing removes only deactivated DIDs, so only those are offered
// as something to fix; DIDs that do not resolve are a reason to wait.

describe('describeWalletCheck', () => {
    it('reports no problems', () => {
        expect(describeWalletCheck({ checked: 4, unresolved: 0, deleted: 0 })).toStrictEqual({
            kind: 'ok',
            message: '4 DIDs checked, no problems found',
        });
    });

    it('does not offer the fix when DIDs only fail to resolve', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 3, deleted: 0 });

        expect(report.kind).toBe('unresolved');
        expect(report.message).toContain('3 DIDs did not resolve');
        expect(report.message).toContain('Check again later');
        expect(report.message).not.toMatch(/remove|fix these/i);
    });

    it('offers the fix when DIDs are deactivated', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 0, deleted: 2 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain('2 deactivated DIDs found');
        expect(report.message).toContain('Remove the deactivated DIDs from the wallet?');
        expect(report.message).not.toContain('did not resolve');
    });

    it('says that unresolved DIDs are kept when it offers the fix', () => {
        const report = describeWalletCheck({ checked: 4, unresolved: 1, deleted: 2 });

        expect(report.kind).toBe('fix');
        expect(report.message).toContain('1 DIDs did not resolve');
        expect(report.message).toContain('fixing the wallet keeps them');
    });
});

describe('describeWalletFix', () => {
    const removed = { idsRemoved: 1, ownedRemoved: 0, heldRemoved: 2, aliasesRemoved: 1 };

    it('lists what was removed', () => {
        expect(describeWalletFix({
            ...removed, idsUnresolved: 0, ownedUnresolved: 0, heldUnresolved: 0, aliasesUnresolved: 0,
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
});
