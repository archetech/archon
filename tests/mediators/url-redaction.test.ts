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
    it.each(KEYED)('removes a URL with %s from text', (_name, url, shown, secrets) => {
        const text = `request to ${url} failed (info={ "requestUrl": "${url}" })`;
        const redacted = redactText(text, [url]);

        expect(redacted).toBe(`request to ${shown} failed (info={ "requestUrl": "${shown}" })`);
        for (const secret of secrets) {
            expect(redacted).not.toContain(secret);
        }
    });

    it('removes a URL from JSON text where escaping changes it', () => {
        const url = 'https://rpc.example/v2/KEY"WITH\\ESCAPES';
        const line = JSON.stringify({ msg: `failed at ${url}` });

        expect(JSON.parse(redactText(line, [url]))).toEqual({ msg: 'failed at https://rpc.example/…' });
    });

    it('leaves numbers and words that also appear in the URL alone', () => {
        const url = 'https://rpc.example/testnet4/api?chainId=11155111';
        const line = JSON.stringify({ chainId: 11155111, network: 'testnet4', msg: 'Ethereum wallet ready' });

        expect(redactText(line, [url])).toBe(line);
    });

    it('removes a URL that begins with another configured URL whole', () => {
        const primary = 'https://rpc.example/rpc';
        const fallback = 'https://rpc.example/rpc?api-key=SECRETKEY123';

        expect(redactText(`primary ${primary}, fallback ${fallback}`, [primary, fallback]))
            .toBe('primary https://rpc.example/…, fallback https://rpc.example/…');
    });

    it('removes a request target that a server echoes without the rest of the URL', () => {
        expect(redactText('Cannot POST /v2/SECRETKEY123', ['https://eth-mainnet.g.alchemy.com/v2/SECRETKEY123']))
            .toBe('Cannot POST /…');
        expect(redactText('Cannot GET /v2/SECRETKEY123/api/v2/tx/t1', ['https://bitcoin-mainnet.g.alchemy.com/v2/SECRETKEY123/api/v2/']))
            .toBe('Cannot GET /…/tx/t1');
        expect(redactText('rejected GET /?api-key=11112222-3333-4444', ['https://mainnet.helius-rpc.com/?api-key=11112222-3333-4444']))
            .toBe('rejected GET /…');
    });

    it('leaves a log line alone where only a word of the URL path appears', () => {
        const line = JSON.stringify({ level: 30, network: 'testnet4', msg: 'Wallet ready' });
        expect(redactText(line, ['https://mempool.space/testnet4/api'])).toBe(line);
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
    function respond(urls: string[], statusCode: number, body: unknown): unknown[] {
        const sent: unknown[] = [];
        const res = { statusCode, json: (sentBody: unknown) => sent.push(sentBody) };
        const next = jest.fn();

        redactJsonResponses(urls)({}, res, next);
        res.json(body);

        expect(next).toHaveBeenCalled();
        return sent;
    }

    it('redacts the body of an error response', () => {
        const url = 'https://rpc.example/v2/SECRETKEY123';
        expect(respond([url], 500, { error: `401 from ${url}` })).toEqual([{ error: '401 from https://rpc.example/…' }]);
    });

    it('sends a successful body unchanged', () => {
        const body = { network: 'testnet4', utxoUrl: 'https://mempool.space/testnet4/api', balance: 0.5 };
        const [sent] = respond(['https://mempool.space/testnet4/api'], 200, body);

        expect(sent).toBe(body);
        expect(JSON.stringify(sent)).toBe('{"network":"testnet4","utxoUrl":"https://mempool.space/testnet4/api","balance":0.5}');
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
