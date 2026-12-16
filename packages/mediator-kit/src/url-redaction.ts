import { format } from 'node:util';

// Hosted RPC providers put the API key in the URL: in the path (Alchemy's
// /v2/<key>, Infura's /v3/<key>, or a bare token), in the query (?api-key=)
// or as a user name and password. Only the scheme, host and port are shown;
// anything else is replaced by an ellipsis.
export function redactUrl(rawUrl: string): string {
    let url: URL;

    try {
        url = new URL(rawUrl);
    } catch {
        return '<invalid URL>';
    }

    const origin = `${url.protocol}//${url.host}`;
    const hidden = url.username || url.password || url.pathname.replace(/\/+$/, '') || url.search || url.hash;
    return hidden ? `${origin}/…` : origin;
}

// The request target of a URL (its path and query), which a server's error
// page can echo without the rest, as in "Cannot POST /v2/<key>". A trailing
// slash is dropped where there is no query, so that the echo of a longer path
// under it is matched too. Nothing is returned for a URL without one.
function requestTarget(url: string): string | undefined {
    try {
        const { pathname, search } = new URL(url);
        const target = search ? `${pathname}${search}` : pathname.replace(/\/+$/, '');
        return target.length > 1 ? target : undefined;
    } catch {
        return undefined;
    }
}

function replaceEach(text: string, forms: string[], shownAs: (form: string) => string): string {
    let result = text;
    for (const form of [...forms].sort((a, b) => b.length - a.length)) {
        result = result.split(form).join(shownAs(form));
    }
    return result;
}

// Replaces each whole occurrence of the URLs in `text` with the form
// redactUrl shows, and then each occurrence of their request targets with
// "/…". RPC clients (ethers, viem) print the URL exactly as it was configured;
// where JSON escaping changes it, its escaped form is replaced too. Longer
// forms go first, so that a URL that begins with another one is not left with
// its remainder, which can hold the key, after the shorter is replaced.
export function redactText(text: string, urls: Array<string | undefined>): string {
    const configured = urls.filter((url): url is string => Boolean(url));
    const shown = new Map<string, string>();

    for (const url of configured) {
        shown.set(url, redactUrl(url));
        const escaped = JSON.stringify(url).slice(1, -1);
        if (escaped !== url) {
            shown.set(escaped, redactUrl(url));
        }
    }

    const targets = configured
        .map(requestTarget)
        .filter((target): target is string => Boolean(target));

    const withoutUrls = replaceEach(text, [...shown.keys()], form => shown.get(form)!);

    // A target right after a slash is the start of a host ("//rpc.example"
    // for the target "/rpc"), not an echoed path.
    let result = withoutUrls;
    for (const target of targets.sort((a, b) => b.length - a.length)) {
        const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        result = result.replace(new RegExp(`(?<!/)${escaped}`, 'g'), '/…');
    }
    return result;
}

// Every string in a JSON value, with redactText applied.
export function redactValue<T>(value: T, urls: Array<string | undefined>): T {
    if (typeof value === 'string') {
        return redactText(value, urls) as T;
    }

    if (Array.isArray(value)) {
        return value.map(item => redactValue(item, urls)) as T;
    }

    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
        return Object.fromEntries(
            Object.entries(value).map(([key, item]) => [key, redactValue(item, urls)]),
        ) as T;
    }

    return value;
}

const REDACTED_URLS = Symbol.for('archon.redactedUrls');

type ConsoleMethod = ((...args: unknown[]) => void) & { [REDACTED_URLS]?: Array<string | undefined> };

// Formats each console line as console would and removes the URLs from it,
// so that an error from an RPC client, which can carry the request URL in its
// message and stack, is never written with the key. A second call replaces
// the URLs rather than wrapping console again.
export function redactConsole(urls: Array<string | undefined>): void {
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
        const current = console[method] as ConsoleMethod;

        if (current[REDACTED_URLS]) {
            current[REDACTED_URLS] = urls;
            continue;
        }

        const redacting: ConsoleMethod = (...args: unknown[]) => {
            current.call(console, redactText(format(...args), redacting[REDACTED_URLS] ?? []));
        };
        redacting[REDACTED_URLS] = urls;
        console[method] = redacting;
    }
}

interface JsonResponse {
    statusCode: number;
    json: (body: unknown) => unknown;
}

// Express middleware that applies redactValue to the JSON body of every error
// response, so that an error message returned to a client does not carry the
// key either. Successful responses are sent unchanged.
export function redactJsonResponses(urls: Array<string | undefined>) {
    return (_req: unknown, res: JsonResponse, next: () => void): void => {
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(res.statusCode >= 400 ? redactValue(body, urls) : body);
        next();
    };
}
