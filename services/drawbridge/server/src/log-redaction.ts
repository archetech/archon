import type { IncomingMessage, ServerResponse } from 'http';
import morgan from 'morgan';

// Request logs record headers. These carry secrets on some routes: access
// tokens, DPoP proofs and Personal Agent Protocol Session JWTs, which also
// name the User; session and sign-in cookies; authorization codes in redirect
// locations; and Cashu tokens, which stay spendable when a payment is refused
// before redemption.
export const REDACTED_LOG_PATHS = [
    'req.headers.authorization',
    'req.headers.dpop',
    'req.headers["poppy-session"]',
    'req.headers.cookie',
    'req.headers["x-archon-admin-key"]',
    'req.headers["x-cashu"]',
    'res.headers["set-cookie"]',
    'res.headers.location',
];

// A Cashu mint or melt quote ID is a bearer secret: anyone who knows the ID of
// a paid mint quote can claim its ecash unless the wallet locked the quote to a
// key (NUT-20). Wallets check a quote at `/cashu/v1/mint/quote/<method>/<id>`
// (and `/melt/...`), so the logged URL of a `/cashu` request keeps the route
// and replaces whatever follows the method with `:quote`. The path is read with
// its dot segments resolved, as the proxy reads it, and the query is dropped.
export function redactLoggedUrl(url: string): string {
    let pathname: string;
    try {
        pathname = new URL(url, 'http://drawbridge').pathname;
    } catch {
        return url;
    }
    if (!/^\/cashu(\/|$)/i.test(pathname)) {
        return url;
    }
    return pathname.replace(/^(\/cashu\/v1\/(?:mint|melt)\/quote\/[^/]+)\/.*$/i, '$1/:quote');
}

// The production request log's options: header redaction, and the URL as
// `redactLoggedUrl` leaves it.
export function requestLogOptions<T>(logger: T) {
    return {
        logger,
        redact: { paths: REDACTED_LOG_PATHS, censor: '[redacted]' },
        serializers: {
            req(req: { url: string }) {
                req.url = redactLoggedUrl(req.url);
                return req;
            },
        },
    };
}

// The development request log: morgan's `dev` format with the URL as
// `redactLoggedUrl` leaves it.
export function devRequestLog(options: morgan.Options<IncomingMessage, ServerResponse> = {}) {
    const dev = (morgan as unknown as { dev: morgan.FormatFn<IncomingMessage, ServerResponse> }).dev;
    return morgan<IncomingMessage, ServerResponse>((tokens, req, res) => {
        const redacted = Object.create(tokens, {
            url: { value: (r: IncomingMessage & { originalUrl?: string }) => redactLoggedUrl(r.originalUrl || r.url || '') },
        });
        return dev(redacted, req, res);
    }, options);
}
