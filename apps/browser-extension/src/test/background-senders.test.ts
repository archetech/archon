import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import '../background/background';
import { CONTENT_SCRIPT_ACTIONS, PRIVILEGED_ACTIONS, SENDER_REFUSED, fromExtensionPage } from '../utils/sender';

type Listener = (
    message: any,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: any) => void,
) => boolean | void;

const BASE = 'chrome-extension://test-extension-id/';

const POPUP: chrome.runtime.MessageSender = { id: 'test-extension-id', url: `${BASE}popup.html` };
const BROWSER_TAB: chrome.runtime.MessageSender = {
    id: 'test-extension-id',
    url: `${BASE}browser.html?tab=viewer`,
    tab: { id: 7, url: `${BASE}browser.html?tab=viewer` } as chrome.tabs.Tab,
};
const CONTENT_SCRIPT: chrome.runtime.MessageSender = {
    id: 'test-extension-id',
    url: 'https://site.example/page',
    origin: 'https://site.example',
    frameId: 0,
    tab: { id: 3, url: 'https://site.example/page' } as chrome.tabs.Tab,
};
const LOOKALIKE_PAGE: chrome.runtime.MessageSender = {
    ...CONTENT_SCRIPT,
    url: `https://site.example/${BASE}popup.html`,
};
const FOREIGN_EXTENSION: chrome.runtime.MessageSender = {
    id: 'other-extension-id',
    url: 'chrome-extension://other-extension-id/popup.html',
};
const TAB_WITHOUT_URL: chrome.runtime.MessageSender = {
    id: 'test-extension-id',
    tab: { id: 4, url: 'https://site.example/' } as chrome.tabs.Tab,
};

const REFUSED_SENDERS: [string, chrome.runtime.MessageSender][] = [
    ['a content script on a web page', CONTENT_SCRIPT],
    ['a web page whose URL contains the extension URL', LOOKALIKE_PAGE],
    ['another extension', FOREIGN_EXTENSION],
    ['a tab sender with no URL', TAB_WITHOUT_URL],
];

const PRIVILEGED_MESSAGES: Record<string, Record<string, unknown>> = {
    STORE_PASSPHRASE: { action: 'STORE_PASSPHRASE', passphrase: 'replaced' },
    GET_PASSPHRASE: { action: 'GET_PASSPHRASE' },
    CLEAR_PASSPHRASE: { action: 'CLEAR_PASSPHRASE' },
    STORE_STATE: { action: 'STORE_STATE', key: 'tab', value: 'replaced' },
    GET_ALL_STATE: { action: 'GET_ALL_STATE' },
    CLEAR_ALL_STATE: { action: 'CLEAR_ALL_STATE' },
    CLEAR_STATE: { action: 'CLEAR_STATE', key: 'tab' },
    APPROVE_NOSTR_ORIGIN: { action: 'APPROVE_NOSTR_ORIGIN', origin: 'https://site.example' },
    NOSTR_RESPONSE: { action: 'NOSTR_RESPONSE', id: 'pending-1', result: 'forged' },
    GET_NOSTR_REQUEST: { action: 'GET_NOSTR_REQUEST', id: 'pending-1' },
    OPEN_BROWSER_WINDOW: { type: 'OPEN_BROWSER_WINDOW', options: { tab: 'viewer', did: 'did:cid:x' } },
};

let listener: Listener;

function ask(message: unknown, sender: chrome.runtime.MessageSender): Promise<any> {
    return new Promise(resolve => {
        listener(message, sender, resolve);
    });
}

async function session(): Promise<Record<string, unknown>> {
    return structuredClone(await chrome.storage.session.get(null));
}

beforeAll(() => {
    const calls = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls;
    listener = calls[calls.length - 1][0] as Listener;
});

beforeEach(async () => {
    await chrome.storage.session.remove(['passphrase', 'extensionState', 'approvedNostrOrigins']);
    await chrome.storage.session.set({
        passphrase: 'secret passphrase',
        extensionState: { tab: 'wallet' },
    });
    vi.mocked(chrome.windows.create).mockClear();
    vi.mocked(chrome.tabs.query).mockClear();
    vi.mocked(chrome.action.openPopup).mockClear();
});

describe('background message senders', () => {
    it('lists each privileged action the test sends', () => {
        expect(Object.keys(PRIVILEGED_MESSAGES).sort()).toEqual([...PRIVILEGED_ACTIONS].sort());
        for (const action of PRIVILEGED_ACTIONS) {
            expect(CONTENT_SCRIPT_ACTIONS.has(action)).toBe(false);
        }
    });

    it('gives the passphrase to the popup', async () => {
        await expect(ask({ action: 'GET_PASSPHRASE' }, POPUP)).resolves.toEqual({ passphrase: 'secret passphrase' });
    });

    it('gives the passphrase and state to the browser page in a tab', async () => {
        await expect(ask({ action: 'GET_PASSPHRASE' }, BROWSER_TAB)).resolves.toEqual({ passphrase: 'secret passphrase' });
        await expect(ask({ action: 'GET_ALL_STATE' }, BROWSER_TAB)).resolves.toEqual({ extensionState: { tab: 'wallet' } });
    });

    it('lets an extension page store and clear the passphrase', async () => {
        await expect(ask({ action: 'STORE_PASSPHRASE', passphrase: 'new' }, POPUP)).resolves.toEqual({ success: true });
        expect((await session()).passphrase).toBe('new');
        await expect(ask({ action: 'CLEAR_PASSPHRASE' }, POPUP)).resolves.toEqual({ success: true });
        expect((await session()).passphrase).toBeUndefined();
    });

    describe.each(REFUSED_SENDERS)('from %s', (_name, sender) => {
        it.each(PRIVILEGED_ACTIONS)('refuses %s and changes nothing', async action => {
            const before = await session();
            const response = await ask(PRIVILEGED_MESSAGES[action], sender);
            expect(response).toEqual({ error: SENDER_REFUSED });
            expect(await session()).toEqual(before);
            expect(chrome.tabs.query).not.toHaveBeenCalled();
            expect(chrome.windows.create).not.toHaveBeenCalled();
        });

        it('refuses a content-script action that also names a type', async () => {
            const response = await ask({ action: 'OPEN_AUTH_TAB', challenge: 'did:cid:x', type: 'OPEN_BROWSER_WINDOW' }, sender);
            expect(response).toEqual({ error: SENDER_REFUSED });
            expect(chrome.action.openPopup).not.toHaveBeenCalled();
        });
    });

    it('opens the auth popup for a content script', async () => {
        await expect(ask({ action: 'OPEN_AUTH_TAB', challenge: 'did:cid:challenge' }, CONTENT_SCRIPT))
            .resolves.toEqual({ success: true });
        expect(chrome.action.openPopup).toHaveBeenCalled();
    });

    it('accepts the other popup handoffs from a content script', async () => {
        await expect(ask({ action: 'OPEN_CREDENTIAL_TAB', credential: 'did:cid:credential' }, CONTENT_SCRIPT))
            .resolves.toEqual({ success: true });
        await expect(ask({ action: 'OPEN_ALIAS_TAB', alias: 'alice', did: 'did:cid:alice' }, CONTENT_SCRIPT))
            .resolves.toEqual({ success: true });
    });

    it('refuses a content-script action from another extension', async () => {
        await expect(ask({ action: 'OPEN_AUTH_TAB', challenge: 'did:cid:x' }, FOREIGN_EXTENSION))
            .resolves.toEqual({ error: SENDER_REFUSED });
    });

    it('takes a NIP-07 request from a content script and shows it only to an extension page', async () => {
        const answer = ask({ action: 'NOSTR_REQUEST', id: 'nostr-1', method: 'getPublicKey' }, CONTENT_SCRIPT);

        await vi.waitFor(() => expect(chrome.windows.create).toHaveBeenCalledWith(
            expect.objectContaining({ url: `${BASE}popup.html?nostrRequest=nostr-1` }),
        ));

        await expect(ask({ action: 'GET_NOSTR_REQUEST', id: 'nostr-1' }, CONTENT_SCRIPT))
            .resolves.toEqual({ error: SENDER_REFUSED });
        await expect(ask({ action: 'GET_NOSTR_REQUEST', id: 'nostr-1' }, POPUP)).resolves.toEqual({
            method: 'getPublicKey',
            params: undefined,
            origin: 'https://site.example',
        });

        await expect(ask({ action: 'NOSTR_RESPONSE', id: 'nostr-1', result: 'forged' }, CONTENT_SCRIPT))
            .resolves.toEqual({ error: SENDER_REFUSED });
        await expect(ask({ action: 'NOSTR_RESPONSE', id: 'nostr-1', result: 'pubkey' }, POPUP))
            .resolves.toEqual({ ok: true });
        await expect(answer).resolves.toEqual({ result: 'pubkey', error: undefined });
    });
});

describe('fromExtensionPage', () => {
    it('accepts the extension pages and a background with no URL', () => {
        expect(fromExtensionPage(POPUP)).toBe(true);
        expect(fromExtensionPage(BROWSER_TAB)).toBe(true);
        expect(fromExtensionPage({ id: 'test-extension-id', url: `${BASE}background.js` })).toBe(true);
        expect(fromExtensionPage({ id: 'test-extension-id' })).toBe(true);
    });

    it('refuses content scripts, other extensions and a missing sender', () => {
        for (const [, sender] of REFUSED_SENDERS) {
            expect(fromExtensionPage(sender)).toBe(false);
        }
        expect(fromExtensionPage(undefined)).toBe(false);
    });
});
