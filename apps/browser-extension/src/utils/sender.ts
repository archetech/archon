// Message senders that the extension's own contexts accept.
//
// The content script runs on every web page and can send runtime messages that
// reach the background and every open extension page. Only the extension's own
// pages (the popup, browser.html, the background) may read or change the
// wallet's passphrase, its session state, or the pages' contents.

/**
 * Actions the content script sends. Each is a request to open the wallet's
 * popup or a NIP-07 request, which the background validates itself. Every
 * other action is privileged and is answered only for the extension's pages.
 */
export const CONTENT_SCRIPT_ACTIONS: ReadonlySet<string> = new Set([
    "NOSTR_REQUEST",
    "OPEN_AUTH_TAB",
    "OPEN_CREDENTIAL_TAB",
    "OPEN_ALIAS_TAB",
    "REQUEST_POPUP_AUTH",
    "REQUEST_POPUP_CREDENTIAL",
]);

/**
 * The privileged actions the background answers, listed for reference and
 * tests. The background refuses any action outside CONTENT_SCRIPT_ACTIONS from
 * a sender that is not an extension page, whether or not it is listed here.
 */
export const PRIVILEGED_ACTIONS: readonly string[] = [
    "STORE_PASSPHRASE",
    "GET_PASSPHRASE",
    "CLEAR_PASSPHRASE",
    "STORE_STATE",
    "GET_ALL_STATE",
    "CLEAR_ALL_STATE",
    "CLEAR_STATE",
    "APPROVE_NOSTR_ORIGIN",
    "NOSTR_RESPONSE",
    "GET_NOSTR_REQUEST",
    "OPEN_BROWSER_WINDOW",
];

export const SENDER_REFUSED = "Sender not allowed";

/**
 * Whether a message comes from one of this extension's own pages or its
 * background. A content script's sender has the web page's URL and a tab.
 * Chrome reports `chrome-extension://<id>/...` and Firefox
 * `moz-extension://<uuid>/...`, which is what `runtime.getURL("")` returns in
 * each.
 */
export function fromExtensionPage(sender: chrome.runtime.MessageSender | undefined): boolean {
    if (!sender || sender.id !== chrome.runtime.id) {
        return false;
    }

    if (typeof sender.url === "string") {
        return sender.url.startsWith(chrome.runtime.getURL(""));
    }

    // An extension context with no document, such as a service worker, may be
    // reported without a URL. A content script always has a tab.
    return !sender.tab;
}

/** The action a message names, from `action` or, for older messages, `type`. */
export function actionOf(message: unknown): string | undefined {
    if (!message || typeof message !== "object") {
        return undefined;
    }
    const { action, type } = message as { action?: unknown; type?: unknown };
    if (typeof action === "string") {
        return action;
    }
    return typeof type === "string" ? type : undefined;
}

/** Whether the background may answer this message from this sender. */
export function senderMayAsk(message: unknown, sender: chrome.runtime.MessageSender | undefined): boolean {
    const action = actionOf(message);
    // The background also dispatches on `type`, so a message from the content
    // script must not carry one.
    const type = (message as { type?: unknown } | null | undefined)?.type;
    if (action !== undefined && CONTENT_SCRIPT_ACTIONS.has(action) && type === undefined) {
        return sender?.id === chrome.runtime.id;
    }
    return fromExtensionPage(sender);
}
