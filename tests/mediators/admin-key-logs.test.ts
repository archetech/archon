import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import express from 'express';
import pinoHttp from 'pino-http';
import request from 'supertest';
import type { DestinationStream, Logger } from 'pino';
import {
    RequestFailedError,
    adminRequest,
    createFetchMnemonic,
    requestFailed,
    requestLogOptions,
} from '@didcid/mediator-kit/admin-requests';
import * as satoshi from '../../services/mediators/satoshi-wallet/src/wallet-service.ts';
import * as ethereum from '../../services/mediators/ethereum-wallet/src/wallet-service.ts';
import * as solana from '../../services/mediators/solana-wallet/src/wallet-service.ts';
import * as filecoin from '../../services/mediators/filecoin-wallet/src/wallet-service.ts';
import * as zcash from '../../services/mediators/zcash-wallet/src/wallet-service.ts';

const ADMIN_KEY = 'admin-key-that-must-not-be-logged';

// A port on loopback with nothing listening, so a connection to it is refused.
async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>(resolve => server.close(() => resolve()));
    return port;
}

// An axios error for a request that sent the admin key, as axios builds one.
function axiosFailure(status?: number, data?: unknown): AxiosError {
    const config = { headers: new AxiosHeaders({ 'X-Archon-Admin-Key': ADMIN_KEY }), url: 'http://keymaster:4226/api/v1/wallet/mnemonic' };
    const response = status === undefined ? undefined : {
        status, statusText: '', headers: {}, config, data,
    };
    return new AxiosError(
        status === undefined ? 'connect ECONNREFUSED 127.0.0.1:4226' : `Request failed with status code ${status}`,
        status === undefined ? 'ECONNREFUSED' : 'ERR_BAD_RESPONSE',
        config as any,
        { _header: `GET /api/v1/wallet/mnemonic HTTP/1.1\r\nX-Archon-Admin-Key: ${ADMIN_KEY}\r\n\r\n` },
        response as any,
    );
}

interface Wallet {
    name: string;
    createLogger(destination: DestinationStream): Logger;
    createFetchMnemonic(config: { keymasterURL: string; adminApiKey?: string }, http?: any): () => Promise<string>;
}

const WALLETS: Wallet[] = [
    { name: 'satoshi', createLogger: d => satoshi.createLogger([], d), createFetchMnemonic: satoshi.createFetchMnemonic },
    { name: 'ethereum', createLogger: d => ethereum.createLogger([], d), createFetchMnemonic: ethereum.createFetchMnemonic },
    { name: 'solana', createLogger: d => solana.createLogger([], d), createFetchMnemonic: solana.createFetchMnemonic },
    { name: 'filecoin', createLogger: d => filecoin.createLogger([], d), createFetchMnemonic: filecoin.createFetchMnemonic },
    { name: 'zcash', createLogger: d => zcash.createLogger(d), createFetchMnemonic: zcash.createFetchMnemonic },
];

function captured(wallet: Wallet) {
    const lines: string[] = [];
    const logger = wallet.createLogger({ write: (line: string) => { lines.push(line); } });
    return { lines, logger };
}

describe('requestFailed', () => {
    it('keeps the status and the error of the response body', () => {
        const error = requestFailed('Wallet anchor request failed', axiosFailure(500, { error: 'Insufficient FIL' }));

        expect(error).toBeInstanceOf(RequestFailedError);
        expect(error.message).toBe('Wallet anchor request failed: Insufficient FIL');
        expect(error.status).toBe(500);
        expect(Object.keys(error).sort()).toEqual(['code', 'name', 'status']);
    });

    it('gives the status where the body has no error', () => {
        expect(requestFailed('Request failed', axiosFailure(401, 'Unauthorized')).message).toBe('Request failed: HTTP 401');
    });

    it('gives the transport error code where there was no answer', () => {
        const error = requestFailed('Request failed', axiosFailure());

        expect(error.message).toBe('Request failed: ECONNREFUSED');
        expect(error.code).toBe('ECONNREFUSED');
        expect(error.status).toBeUndefined();
    });

    it('gives the message of an error that is not an HTTP failure', () => {
        expect(requestFailed('Request failed', new Error('Invalid URL')).message).toBe('Request failed: Invalid URL');
    });

    it('holds nothing of the request', () => {
        const error = requestFailed('Request failed', axiosFailure(500, { error: 'boom' }));

        expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(ADMIN_KEY);
    });
});

describe('adminRequest', () => {
    it('returns what the request returns', async () => {
        await expect(adminRequest('Request failed', async () => 42)).resolves.toBe(42);
    });

    it('rethrows a failure without the request', async () => {
        const failure = await adminRequest('Request failed', () => Promise.reject(axiosFailure())).catch(error => error);

        expect(failure).toBeInstanceOf(RequestFailedError);
        expect(failure.config).toBeUndefined();
        expect(failure.request).toBeUndefined();
    });
});

describe('createFetchMnemonic', () => {
    it('fails on a refused connection without the admin key', async () => {
        const port = await closedPort();
        const fetchMnemonic = createFetchMnemonic({ keymasterURL: `http://127.0.0.1:${port}`, adminApiKey: ADMIN_KEY }, axios);
        const failure = await fetchMnemonic().catch(error => error);

        expect(failure).toBeInstanceOf(RequestFailedError);
        expect(failure.message).toBe('Keymaster mnemonic request failed: ECONNREFUSED');
        expect(failure.code).toBe('ECONNREFUSED');
        expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain(ADMIN_KEY);
    });
});

describe.each(WALLETS)('the $name wallet', wallet => {
    let keymaster: Server;
    let keymasterURL: string;

    beforeAll(async () => {
        const app = express();
        app.get('/api/v1/wallet/mnemonic', (_req, res) => {
            res.status(401).json({ error: 'Unauthorized' });
        });
        keymaster = await new Promise<Server>(resolve => {
            const started = app.listen(0, '127.0.0.1', () => resolve(started));
        });
        keymasterURL = `http://127.0.0.1:${(keymaster.address() as AddressInfo).port}`;
    });

    afterAll(async () => {
        await new Promise<void>(resolve => keymaster.close(() => resolve()));
    });

    it('logs a refused mnemonic fetch without the admin key', async () => {
        const port = await closedPort();
        const fetchMnemonic = wallet.createFetchMnemonic({ keymasterURL: `http://127.0.0.1:${port}`, adminApiKey: ADMIN_KEY });
        const failure = await fetchMnemonic().catch(error => error);
        const { lines, logger } = captured(wallet);

        logger.error({ err: failure }, 'Wallet setup failed');

        expect(failure.message).toBe('Keymaster mnemonic request failed: ECONNREFUSED');
        expect(lines.join('')).toContain('ECONNREFUSED');
        expect(lines.join('')).not.toContain(ADMIN_KEY);
    });

    it('logs a refused mnemonic request without the admin key', async () => {
        const fetchMnemonic = wallet.createFetchMnemonic({ keymasterURL, adminApiKey: ADMIN_KEY });
        const failure = await fetchMnemonic().catch(error => error);
        const { lines, logger } = captured(wallet);

        logger.error({ err: failure }, 'Wallet setup failed');

        expect(failure.message).toBe('Keymaster mnemonic request failed: Unauthorized');
        expect(failure.status).toBe(401);
        expect(lines.join('')).not.toContain(ADMIN_KEY);
    });

    it('logs an axios error without its request', async () => {
        const { lines, logger } = captured(wallet);

        logger.error({ err: axiosFailure() }, 'Request failed');
        logger.error({ err: axiosFailure(500, { error: 'boom' }) }, 'Request failed');
        logger.error({ error: axiosFailure() }, 'Request failed');

        expect(lines).toHaveLength(3);
        expect(lines.join('')).not.toContain(ADMIN_KEY);
        expect(JSON.parse(lines[1]).err.status).toBe(500);
    });

    it('logs a failed request without the request of the error it failed with', async () => {
        const { lines, logger } = captured(wallet);
        const app = express();
        app.use((pinoHttp as any)(requestLogOptions(logger)));
        app.get('/wallet/anchor', (_req, res) => {
            (res as any).err = axiosFailure(500, { error: 'boom' });
            res.status(500).json({ error: 'boom' });
        });

        await request(app).get('/wallet/anchor').expect(500);

        expect(lines).toHaveLength(1);
        const line = JSON.parse(lines[0]);
        expect(line.err.status).toBe(500);
        expect(line.err.config).toBeUndefined();
        expect(line.err.request).toBeUndefined();
        expect(lines[0]).not.toContain(ADMIN_KEY);
    });

    it('logs requests without the admin key or credentials', async () => {
        const { lines, logger } = captured(wallet);
        const app = express();
        app.use((pinoHttp as any)(requestLogOptions(logger)));
        app.get('/wallet/balance', (_req, res) => {
            res.json({ ok: true });
        });

        await request(app)
            .get('/wallet/balance')
            .set('X-Archon-Admin-Key', ADMIN_KEY)
            .set('Authorization', `Bearer ${ADMIN_KEY}`)
            .expect(200);

        expect(lines.join('')).toContain('/wallet/balance');
        expect(lines.join('')).not.toContain(ADMIN_KEY);
    });
});
