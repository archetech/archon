import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import WalletTab from '../components/WalletTab';

// Hoisted above the imports with vi.mock, which reads them.
const { keymaster, snackbar } = vi.hoisted(() => ({
    keymaster: {
        checkWallet: vi.fn(),
        fixWallet: vi.fn(),
    },
    snackbar: {
        setError: vi.fn(),
        setSuccess: vi.fn(),
        setWarning: vi.fn(),
    },
}));

vi.mock('@didcid/wallet-ui', async (importOriginal) => ({
    ...await importOriginal<typeof import('@didcid/wallet-ui')>(),
    useWalletContext: () => ({
        keymaster,
        initialiseWallet: vi.fn(),
        handleWalletUploadFile: vi.fn(),
        pendingMnemonic: '',
        setPendingMnemonic: vi.fn(),
        pendingWallet: null,
        setPendingWallet: vi.fn(),
    }),
    useSnackbar: () => snackbar,
}));

const clean = {
    checked: 3, unresolved: 0, deleted: 0, ownedElsewhere: 0, ownedMissing: 0,
    ownedUnchecked: [], ownedIncomplete: [], ownedStoreIncomplete: false,
    backupSize: 1000, backupLimit: 65536,
};

beforeEach(() => {
    vi.clearAllMocks();
});

describe('WalletTab Check', () => {
    it('reports no problems without offering the fix', async () => {
        keymaster.checkWallet.mockResolvedValue(clean);
        render(<WalletTab />);

        await userEvent.click(screen.getByRole('button', { name: 'Check' }));

        expect(snackbar.setSuccess).toHaveBeenCalledWith('3 DIDs checked, no problems found');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('offers the fix for missing owned assets and reports what it added', async () => {
        keymaster.checkWallet.mockResolvedValue({ ...clean, ownedMissing: 1 });
        keymaster.fixWallet.mockResolvedValue({
            idsRemoved: 0, ownedRemoved: 0, heldRemoved: 0, aliasesRemoved: 0,
            idsUnresolved: 0, ownedUnresolved: 0, heldUnresolved: 0, aliasesUnresolved: 0,
            ownedElsewhere: 0, ownedAdded: 1,
        });
        render(<WalletTab />);

        await userEvent.click(screen.getByRole('button', { name: 'Check' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('1 assets that the node lists');
        await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));

        expect(keymaster.fixWallet).toHaveBeenCalledTimes(1);
        expect(snackbar.setSuccess).toHaveBeenCalledWith(expect.stringContaining('1 owned assets added from the node'));
    });

    it('offers the fix while the owned store is incomplete', async () => {
        keymaster.checkWallet.mockResolvedValue({ ...clean, ownedStoreIncomplete: true });
        render(<WalletTab />);

        await userEvent.click(screen.getByRole('button', { name: 'Check' }));

        expect((await screen.findByRole('dialog')).textContent).toContain('rebuild the incomplete lists of owned assets');
    });

    it('shows a failed move into the owned store as a warning', async () => {
        keymaster.checkWallet.mockResolvedValue({ ...clean, ownedMigrationError: 'quota exceeded' });
        render(<WalletTab />);

        await userEvent.click(screen.getByRole('button', { name: 'Check' }));

        expect(snackbar.setWarning).toHaveBeenCalledWith(expect.stringContaining('quota exceeded'));
        expect(screen.queryByRole('dialog')).toBeNull();
    });
});
