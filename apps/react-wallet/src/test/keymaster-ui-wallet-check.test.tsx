import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import KeymasterUI from '../../../../packages/keymaster-ui/src/KeymasterUI.jsx';

// The standalone clients show the result of Check as the wallets do: no
// problems and a completed fix as a success, a reason to wait as a warning,
// and something the fix can change as a question.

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

async function check(result: object) {
    fns.checkWallet = vi.fn(async () => result);
    render(<Panel keymaster={keymaster} title="Test" />);
    const user = userEvent.setup();

    await user.click((await screen.findAllByRole('tab', { name: 'Wallet' }))[0]);
    await user.click(await screen.findByRole('button', { name: 'Check...' }));
    return user;
}

describe('Check in the standalone clients', () => {
    it('shows no problems as a success', async () => {
        await check(clean);

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('3 DIDs checked, no problems found');
        expect(alert.className).toContain('Success');
    });

    it('shows DIDs that did not resolve as a warning', async () => {
        await check({ ...clean, unresolved: 2 });

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('2 DIDs did not resolve');
        expect(alert.className).toContain('Warning');
        expect(fns.fixWallet).not.toHaveBeenCalled();
    });

    it('offers the fix for missing assets and shows what it added', async () => {
        const user = await check({ ...clean, ownedMissing: 2 });

        const dialog = await screen.findByRole('dialog');
        expect(dialog.textContent).toContain('It will add the 2 missing assets.');
        await user.click(within(dialog).getByRole('button', { name: 'OK' }));

        expect(fns.fixWallet).toHaveBeenCalledTimes(1);
        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('2 owned assets added from the node');
        expect(alert.className).toContain('Success');
    });
});
