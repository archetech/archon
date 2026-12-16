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

// Replaces each whole occurrence of the URLs in `text` with the form
// redactUrl shows. RPC clients (ethers, viem) print the URL exactly as it was
// configured; where JSON escaping changes it, its escaped form is replaced too.
// Longer URLs go first, so that a URL that begins with another one is not
// left with its remainder, which can hold the key, after the shorter is replaced.
export function redactText(text: string, urls: Array<string | undefined>): string {
    let result = text;
    const longestFirst = urls
        .filter((url): url is string => Boolean(url))
        .sort((a, b) => b.length - a.length);

    for (const url of longestFirst) {
        const shown = redactUrl(url);
        const escaped = JSON.stringify(url).slice(1, -1);
        for (const form of escaped === url ? [url] : [url, escaped]) {
            result = result.split(form).join(shown);
        }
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
