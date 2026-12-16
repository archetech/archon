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

// Parts of a URL long enough to be a key, rather than a word such as "v2" or
// "rpc", found again on their own in case a library re-encodes the URL.
const MIN_SECRET_LENGTH = 8;

function decoded(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function secretsOf(url: URL): string[] {
    const parts = [
        url.username,
        url.password,
        ...url.pathname.split('/'),
        ...[...url.searchParams.values()],
        url.hash.replace(/^#/, ''),
    ];

    return parts
        .flatMap(part => [part, decoded(part), encodeURIComponent(decoded(part))])
        .filter(part => part.length >= MIN_SECRET_LENGTH);
}

function replaceAll(text: string, forms: string[], replacement: string): string {
    const longestFirst = [...new Set(forms)].sort((a, b) => b.length - a.length);
    return longestFirst.reduce((result, form) => result.split(form).join(replacement), text);
}

// Replaces each of the URLs in `text` with the form redactUrl shows, then
// any of their secret parts that remain.
export function redactText(text: string, urls: Array<string | undefined>): string {
    let result = text;

    for (const rawUrl of urls) {
        if (!rawUrl) {
            continue;
        }

        let url: URL | undefined;
        try {
            url = new URL(rawUrl);
        } catch {
            url = undefined;
        }

        const forms = [rawUrl, rawUrl.replace(/\/+$/, '')];
        if (url) {
            forms.push(url.href, url.href.replace(/\/+$/, ''));
        }
        result = replaceAll(result, forms.filter(Boolean), redactUrl(rawUrl));

        if (url) {
            result = replaceAll(result, secretsOf(url), '<redacted>');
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
    json: (body: unknown) => unknown;
}

// Express middleware that applies redactValue to every JSON body, so that an
// error message returned to a client does not carry the key either.
export function redactJsonResponses(urls: Array<string | undefined>) {
    return (_req: unknown, res: JsonResponse, next: () => void): void => {
        const json = res.json.bind(res);
        res.json = (body: unknown) => json(redactValue(body, urls));
        next();
    };
}
