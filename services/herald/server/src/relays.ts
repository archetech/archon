// Sends a signed Nostr event to relays. The relays are named by whoever sends a
// zap, so only public wss:// relays are used, and the address a connection is
// made to is the address that was checked: the hostname is resolved once, the
// connection is refused when any answer is a private address, and the socket
// is opened to those answers with the original Host and TLS server name.
import { lookup as dnsLookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { Agent, WebSocket } from 'undici';
import { isPrivateHostname } from '@didcid/common/net-node';

// The most relays a receipt is sent to.
export const MAX_RELAYS = 8;
// How long a relay has to accept the connection and answer the event.
export const RELAY_TIMEOUT_MS = 10_000;

function hostOf(url: URL): string {
    // An IPv6 literal is written in brackets in a URL.
    return url.hostname.replace(/^\[(.*)\]$/, '$1');
}

// The relays a receipt may be sent to: wss:// addresses whose host is not a
// private address literal, each once, at most MAX_RELAYS of them. A hostname
// that resolves to a private address is refused when the connection is made.
export function relayTargets(relays: string[]): string[] {
    const targets: string[] = [];

    for (const relay of relays) {
        let url: URL;
        try {
            url = new URL(relay.trim());
        }
        catch {
            continue;
        }
        if (url.protocol !== 'wss:' || url.username || url.password || isPrivateHostname(hostOf(url))) {
            continue;
        }
        url.hash = '';
        const target = url.toString();
        if (!targets.includes(target)) {
            targets.push(target);
        }
        if (targets.length === MAX_RELAYS) {
            break;
        }
    }

    return targets;
}

export type Resolver = (hostname: string) => Promise<{ address: string; family: number }[]>;

const systemResolver: Resolver = hostname => new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses));
});

// A socket lookup that answers only with public addresses: one private answer
// refuses the whole name, and the answers handed to the socket are the ones
// that were checked.
export function publicLookupWith(resolve: Resolver): LookupFunction {
    return (hostname, options, callback) => {
        resolve(hostname).then(addresses => {
            if (!addresses.length || addresses.some(({ address }) => !isIP(address) || isPrivateHostname(address))) {
                callback(new Error(`refusing DNS resolution to private address for ${hostname}`), '', 0);
                return;
            }
            const family = options.family;
            const candidates = family === 4 || family === 6
                ? addresses.filter(address => address.family === family) : addresses;
            if (!candidates.length) {
                callback(new Error(`no matching address for ${hostname}`), '', 0);
                return;
            }
            if ((options as { all?: boolean }).all) {
                callback(null, candidates as any, 0);
            }
            else {
                callback(null, candidates[0].address, candidates[0].family);
            }
        }, error => callback(error, '', 0));
    };
}

// The part of a WebSocket the writer uses.
// The largest message read from a relay.
export const RELAY_MESSAGE_LIMIT = 64 * 1024;

export interface RelaySocket {
    send(data: string): void;
    close(): void;
    addEventListener(type: 'open' | 'message' | 'error' | 'close', listener: (event: any) => void): void;
}

export type RelayConnector = (relay: string) => RelaySocket;

// The connections to relays: each looked-up address must be public. A relay
// chooses what it sends back, and only a short OK is read, so its messages are
// limited far below undici's default of 128 MB.
export function relayDispatcher(resolve: Resolver = systemResolver): Agent {
    return new Agent({
        connect: { lookup: publicLookupWith(resolve) },
        webSocket: { maxPayloadSize: RELAY_MESSAGE_LIMIT, maxFragments: 16 },
    });
}

// Opens a WebSocket to a public wss:// relay.
export function publicRelayConnector(resolve: Resolver = systemResolver): RelayConnector {
    const dispatcher = relayDispatcher(resolve);

    return (relay: string) => {
        const url = new URL(relay);
        // An address literal is not looked up, so it is checked here.
        if (url.protocol !== 'wss:' || isPrivateHostname(hostOf(url))) {
            throw new Error(`refusing connection to non-public relay ${url.host}`);
        }
        return new WebSocket(url, { dispatcher }) as unknown as RelaySocket;
    };
}

export interface RelayResult {
    relay: string;
    ok: boolean;
    message?: string;
}

// Sends ["EVENT", event] to one relay and waits for its OK, the connection to
// close or the timeout, whichever comes first.
function sendToRelay(event: { id: string }, relay: string, connect: RelayConnector, timeoutMs: number): Promise<RelayResult> {
    return new Promise(resolve => {
        let socket: RelaySocket | null = null;
        let done = false;

        const finish = (result: RelayResult) => {
            if (done) {
                return;
            }
            done = true;
            clearTimeout(timer);
            try {
                socket?.close();
            }
            catch {
                // Already closed.
            }
            resolve(result);
        };

        const timer = setTimeout(() => finish({ relay, ok: false, message: 'timed out' }), timeoutMs);

        try {
            socket = connect(relay);
        }
        catch (error: any) {
            finish({ relay, ok: false, message: error?.message ?? String(error) });
            return;
        }

        socket.addEventListener('open', () => {
            try {
                socket!.send(JSON.stringify(['EVENT', event]));
            }
            catch (error: any) {
                finish({ relay, ok: false, message: error?.message ?? String(error) });
            }
        });
        socket.addEventListener('message', (message: { data: unknown }) => {
            let reply: unknown;
            try {
                reply = JSON.parse(String(message.data));
            }
            catch {
                return;
            }
            if (Array.isArray(reply) && reply[0] === 'OK' && reply[1] === event.id) {
                finish({ relay, ok: reply[2] === true, message: typeof reply[3] === 'string' ? reply[3] : undefined });
            }
        });
        socket.addEventListener('error', (error: { message?: string; error?: { message?: string } }) => {
            finish({ relay, ok: false, message: error?.error?.message || error?.message || 'connection failed' });
        });
        socket.addEventListener('close', () => {
            finish({ relay, ok: false, message: 'closed before OK' });
        });
    });
}

export interface PublishOptions {
    connect?: RelayConnector;
    timeoutMs?: number;
}

// Sends an event to each relay that relayTargets accepts, at once.
export function publishToRelays(event: { id: string }, relays: string[], options: PublishOptions = {}): Promise<RelayResult[]> {
    const connect = options.connect ?? defaultConnector();
    const timeoutMs = options.timeoutMs ?? RELAY_TIMEOUT_MS;
    return Promise.all(relayTargets(relays).map(relay => sendToRelay(event, relay, connect, timeoutMs)));
}

let sharedConnector: RelayConnector | null = null;

function defaultConnector(): RelayConnector {
    sharedConnector ??= publicRelayConnector();
    return sharedConnector;
}
