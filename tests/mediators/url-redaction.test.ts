import { jest } from '@jest/globals';
import {
    redactConsole,
    redactJsonResponses,
    redactText,
    redactUrl,
    redactValue,
} from '../../services/mediators/satoshi-wallet/src/url-redaction.ts';

// The forms in which hosted RPC providers carry a key in the URL.
const KEYED = [
    ['an Alchemy /v2/ key', 'https://eth-mainnet.g.alchemy.com/v2/SECRETKEY123', 'https://eth-mainnet.g.alchemy.com/…', ['SECRETKEY123']],
    ['an Infura /v3/ key', 'https://mainnet.infura.io/v3/0123456789abcdef', 'https://mainnet.infura.io/…', ['0123456789abcdef']],
    ['a bare path token', 'https://example.quiknode.pro/f00dbabe12345678/', 'https://example.quiknode.pro/…', ['f00dbabe12345678']],
    ['an api-key query value', 'https://mainnet.helius-rpc.com/?api-key=11112222-3333-4444', 'https://mainnet.helius-rpc.com/…', ['11112222-3333-4444']],
    ['a user name and password', 'http://rpcuser:rpcpassword99@bitcoind:8332', 'http://bitcoind:8332/…', ['rpcuser', 'rpcpassword99']],
] as const;

describe('redactUrl', () => {
    it.each(KEYED)('shows only the origin of a URL with %s', (_name, url, shown, secrets) => {
        expect(redactUrl(url)).toBe(shown);
        for (const secret of secrets) {
            expect(redactUrl(url)).not.toContain(secret);
        }
    });

    it('shows a URL that has nothing but an origin as it is', () => {
        expect(redactUrl('http://geth:8545')).toBe('http://geth:8545');
        expect(redactUrl('https://api.mainnet-beta.solana.com/')).toBe('https://api.mainnet-beta.solana.com');
    });

    it('shows nothing of a value that is not a URL', () => {
        expect(redactUrl('not a url SECRETKEY123')).toBe('<invalid URL>');
    });
});

describe('redactText', () => {
    it.each(KEYED)('removes a URL with %s from text, and its key on its own', (_name, url, shown, secrets) => {
        const text = `request to ${url} failed (info={ "requestUrl": "${url}" }); key ${secrets[secrets.length - 1]}`;
        const redacted = redactText(text, [url]);

        expect(redacted).toContain(`request to ${shown}`);
        for (const secret of secrets.filter(secret => secret.length >= 8)) {
            expect(redacted).not.toContain(secret);
        }
    });

    it('removes a key that a library percent-encoded', () => {
        const url = 'https://rpc.example/key%2Fwith%2Fslashes';
        expect(redactText('GET https://rpc.example/key/with/slashes', [url])).not.toContain('key/with/slashes');
        expect(redactText('token key%2Fwith%2Fslashes', [url])).toBe('token <redacted>');
    });

    it('leaves text without the URLs, and URLs that are not set, alone', () => {
        expect(redactText('Connected to chain ID 1', ['https://rpc.example/v2/SECRETKEY123', undefined])).toBe('Connected to chain ID 1');
    });
});

describe('redactValue', () => {
    it('redacts every string in a JSON value', () => {
        const url = 'https://rpc.example/v2/SECRETKEY123';
        expect(redactValue({ error: `bad ${url}`, list: [url, 3], nested: { ok: true } }, [url])).toEqual({
            error: 'bad https://rpc.example/…',
            list: ['https://rpc.example/…', 3],
            nested: { ok: true },
        });
    });
});

describe('redactJsonResponses', () => {
    it('redacts the body of every JSON response', () => {
        const url = 'https://rpc.example/v2/SECRETKEY123';
        const sent: unknown[] = [];
        const res = { json: (body: unknown) => sent.push(body) };
        const next = jest.fn();

        redactJsonResponses([url])({}, res, next);
        res.json({ error: `401 from ${url}` });

        expect(next).toHaveBeenCalled();
        expect(sent).toEqual([{ error: '401 from https://rpc.example/…' }]);
    });
});

describe('redactConsole', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('formats each console line and removes the URLs from it', () => {
        const lines: unknown[][] = [];
        jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
            lines.push(args);
        });

        redactConsole(['https://rpc.example/v2/FIRSTKEY123']);
        redactConsole(['https://rpc.example/v2/SECRETKEY123']);
        console.error('failed:', new Error('401 at https://rpc.example/v2/SECRETKEY123'));

        expect(lines).toHaveLength(1);
        expect(lines[0]).toHaveLength(1);
        expect(lines[0][0]).toContain('failed: Error: 401 at https://rpc.example/…');
        expect(String(lines[0][0])).not.toContain('SECRETKEY123');
    });
});
