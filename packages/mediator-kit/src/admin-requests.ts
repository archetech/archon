// Requests that send the node's admin key, and keeping that key out of logs.
//
// An HTTP client's error carries the request it failed on: axios puts the
// request config, headers included, on the error as `config`, and the Node
// request, whose raw header text includes them again, as `request`. A logger's
// error serializer or `console.error(error)` prints both, so an error from a
// request that sent the admin key would put the key in the log.

export const ARCHON_ADMIN_HEADER = 'X-Archon-Admin-Key';

// A failed request, holding only the response status or the transport error
// code and a message. It never holds the request.
export class RequestFailedError extends Error {
    readonly status?: number;
    readonly code?: string;

    constructor(message: string, status?: number, code?: string) {
        super(message);
        this.name = 'RequestFailedError';
        if (status !== undefined) {
            this.status = status;
        }
        if (code !== undefined) {
            this.code = code;
        }
    }
}

interface FailureLike {
    response?: { status?: unknown; data?: unknown };
    code?: unknown;
    message?: unknown;
}

// The `error` string of an Archon service's JSON error body.
function bodyError(data: unknown): string | undefined {
    const error = data && typeof data === 'object' ? (data as { error?: unknown }).error : undefined;
    return typeof error === 'string' ? error : undefined;
}

// The same failure as a RequestFailedError, described as `<what>: <detail>`.
// The detail is the `error` of the response body, or the HTTP status, where the
// server answered; otherwise the transport error code, such as ECONNREFUSED.
export function requestFailed(what: string, error: unknown): RequestFailedError {
    const failure = (error && typeof error === 'object' ? error : {}) as FailureLike;
    const status = typeof failure.response?.status === 'number' ? failure.response.status : undefined;
    const code = typeof failure.code === 'string' ? failure.code : undefined;

    const answered = bodyError(failure.response?.data);

    let detail: string;
    if (answered) {
        detail = answered;
    } else if (status !== undefined) {
        detail = `HTTP ${status}`;
    } else if (code) {
        detail = code;
    } else if (typeof failure.message === 'string' && failure.message) {
        detail = failure.message;
    } else if (typeof error === 'string' && error) {
        detail = error;
    } else {
        detail = 'request failed';
    }

    return new RequestFailedError(`${what}: ${detail}`, status, code);
}

// Sends a request and turns any failure into a RequestFailedError.
export async function adminRequest<T>(what: string, send: () => Promise<T>): Promise<T> {
    try {
        return await send();
    } catch (error) {
        throw requestFailed(what, error);
    }
}

// Headers for a request to another Archon service, with the admin key where
// one is configured.
export function adminHeaders(adminApiKey: string | undefined, headers: Record<string, string> = {}): Record<string, string> {
    return adminApiKey ? { ...headers, [ARCHON_ADMIN_HEADER]: adminApiKey } : { ...headers };
}

export interface HttpGet {
    get(url: string, options: { headers: Record<string, string> }): Promise<{ data: any }>;
}

// Fetches the node's mnemonic from Keymaster, which every wallet service
// derives its keys from.
export function createFetchMnemonic(config: { keymasterURL: string; adminApiKey?: string }, http: HttpGet) {
    return async function fetchMnemonic(): Promise<string> {
        const response = await adminRequest('Keymaster mnemonic request failed', () =>
            http.get(`${config.keymasterURL}/api/v1/wallet/mnemonic`, { headers: adminHeaders(config.adminApiKey) }));
        return response.data.mnemonic;
    };
}

// Paths for pino's `redact` option: the admin key and credentials in a logged
// request's headers (pino-http logs `req.headers`), and in the request config
// of any error logged under another key than `err`.
export const SECRET_LOG_PATHS = [
    'req.headers["x-archon-admin-key"]',
    'req.headers.authorization',
    'req.headers.cookie',
    '*.config.headers["X-Archon-Admin-Key"]',
    '*.config.headers["x-archon-admin-key"]',
    '*.config.headers.Authorization',
    '*.config.headers.authorization',
    '*.config.auth',
];

// Removes the request from an error as a logger's error serializer gives it,
// keeping the response status. Pass it the serializer's output: it changes
// that object and returns it.
export function withoutRequest<T>(serialized: T): T {
    if (!serialized || typeof serialized !== 'object') {
        return serialized;
    }

    const fields = serialized as Record<string, unknown>;
    const response = fields.response as { status?: unknown } | undefined;
    if (fields.status === undefined && typeof response?.status === 'number') {
        fields.status = response.status;
    }
    delete fields.config;
    delete fields.request;
    delete fields.response;

    if (fields.cause && typeof fields.cause === 'object') {
        withoutRequest(fields.cause);
    }
    return serialized;
}

// Options for a pino logger that keep the admin key and credentials out of its
// lines. `serializeError` is pino's `stdSerializers.err`, passed in because
// this package imports only Node built-ins.
export function secretFreeLogOptions(serializeError: (error: any) => unknown) {
    return {
        redact: { paths: SECRET_LOG_PATHS, censor: '[redacted]' },
        serializers: { err: (error: unknown) => withoutRequest(serializeError(error)) },
    };
}

// Options for pino-http. pino-http logs through a child logger with its own
// error serializer, which replaces the logger's, so the request is removed
// from a logged error here as well. pino-http passes this serializer the
// output of the standard one. Request headers are redacted by the logger's
// `redact` paths.
export function requestLogOptions<L>(logger: L) {
    return { logger, serializers: { err: withoutRequest } };
}
