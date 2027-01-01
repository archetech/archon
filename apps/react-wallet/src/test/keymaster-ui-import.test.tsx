import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import KeymasterUI from '../../../../packages/keymaster-ui/src/KeymasterUI.jsx';

// Importing a recovery phrase in the standalone clients: a phrase that was
// never backed up gives a new wallet, and any other recovery failure is shown.

const ALICE = 'did:cid:alice';

const clean = {
    checked: 3, unresolved: 0, deleted: 0, ownedElsewhere: 0, ownedMissing: 0,
    ownedUnchecked: [], ownedIncomplete: [], ownedStoreIncomplete: false,
    backupSize: 1000, backupLimit: 65536,
};

const fns: Record<string, any> = {};
// The component reads a great deal on mount that has nothing to do with Check.
const keymaster = new Proxy(fns, {
    get(target, key: string) {
        if (key === 'then') {
            return undefined;
        }
        target[key] ??= vi.fn(async () => []);
        return target[key];
    },
});

const Panel = KeymasterUI as any;

beforeEach(() => {
    for (const key of Object.keys(fns)) {
        delete fns[key];
    }
    Object.assign(fns, {
        getCurrentId: vi.fn(async () => 'Alice'),
        listIds: vi.fn(async () => ['Alice']),
        listAliases: vi.fn(async () => ({})),
        listRegistries: vi.fn(async () => ['hyperswarm']),
        getVersion: vi.fn(async () => ({ version: '0', commit: 'test' })),
        resolveDID: vi.fn(async (id: string) => ({
            didDocument: { id: id === 'Alice' ? ALICE : id, service: [] },
            didDocumentData: {},
            didDocumentMetadata: { version: 1 },
            didDocumentRegistration: {},
        })),
        fixWallet: vi.fn(async () => ({
            idsRemoved: 0, ownedRemoved: 0, heldRemoved: 0, aliasesRemoved: 0,
            idsUnresolved: 0, ownedUnresolved: 0, heldUnresolved: 0, aliasesUnresolved: 0,
            ownedElsewhere: 0, ownedAdded: 2,
        })),
    });
});

afterEach(() => {
    vi.restoreAllMocks();
});

async function importPhrase(recover: () => Promise<unknown>) {
    fns.newWallet = vi.fn(async () => ({}));
    fns.recoverWallet = vi.fn(recover);
    render(<Panel keymaster={keymaster} title="Test" />);
    const user = userEvent.setup();

    await user.click((await screen.findAllByRole('tab', { name: 'Wallet' }))[0]);
    await user.click(await screen.findByRole('button', { name: 'Import...' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'one two three');
    await user.click(within(dialog).getByRole('button', { name: 'OK' }));
}

describe('Import in the standalone clients', () => {
    it('takes a phrase with no backup as a new wallet', async () => {
        await importPhrase(async () => { throw new Error('Invalid parameter: no wallet backup found'); });

        await vi.waitFor(() => expect(fns.recoverWallet).toHaveBeenCalled());
        expect(fns.newWallet).toHaveBeenCalledWith('one two three', true);
        expect(screen.queryByText(/no wallet backup found/)).toBeNull();
    });

    it('shows any other recovery failure', async () => {
        await importPhrase(async () => { throw new Error('Invalid parameter: wallet backup cannot be decrypted'); });

        expect(await screen.findByText(/wallet backup cannot be decrypted/)).toBeTruthy();
    });
});
