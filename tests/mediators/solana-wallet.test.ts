import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { runInNewContext } from 'node:vm';
import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import ts from 'typescript';
import type { Logger } from 'pino';
import { WalletKeys } from '../../services/mediators/solana-wallet/src/wallet-keys.ts';
import { deriveKeypair } from '../../services/mediators/solana-wallet/src/derivation.ts';
import {
    ARCHON_ADMIN_HEADER,
    batchHashForDid,
    buildMemo,
    createFetchMnemonic,
    createLogger,
    createRequireAdminKey,
    createWalletService,
    defaultRegistryKeypair,
    lamportsToSol,
    normalizePath,
    rpcNumber,
    readsJson,
} from '../../services/mediators/solana-wallet/src/wallet-service.ts';
import type { IntervalTimers } from '../../services/mediators/solana-wallet/src/wallet-service.ts';
import type { AppConfig } from '../../services/mediators/solana-wallet/src/config.ts';
import { logStartup } from '../../services/mediators/solana-wallet/src/wallet-api.ts';

// The wallet's own packages, which the root does not have.
const walletRequire = createRequire(new URL('../../services/mediators/solana-wallet/package.json', import.meta.url));
const sdk = walletRequire('@solana/web3.js');
const { derivePath } = await import(walletRequire.resolve('ed25519-hd-key'));
const { mnemonicToSeedSync } = walletRequire('bip39');

// BIP-39 test mnemonics (DO NOT use for real funds)
const mnemonic = 'abandon '.repeat(11) + 'about';
const otherMnemonic = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const memoProgramId = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';
const registryAddress = 'BxFUuKEhYMrKYB1vDngAvN8d21zU8jGptpnUMs6kjYxr';
const mainnetRegistryAddress = '95hRcJGhvVEKDDmbT4oizWLJkjfHdAmdFVLzWtE9wKys';
// The address the common Solana wallets derive for the mnemonic above at
// m/44'/501'/0'/0'.
const walletAddress = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk';
const ADMIN_KEY = 'test-admin';
const BLOCKHASH = '1'.repeat(32);

function source(service: string, file: string) {
    return ts.createSourceFile(file, readFileSync(`services/mediators/${service}/src/${file}.ts`, 'utf8'), ts.ScriptTarget.Latest, true);
}

function evaluate(code: string, globals: Record<string, unknown>) {
    return runInNewContext(ts.transpileModule(code, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
    }).outputText, { Buffer, ...globals });
}

it.each(['solana', 'solana-wallet'])('%s keeps deterministic registry addresses with async keys', async service => {
    const file = source(service, 'config');
    const code = file.statements.filter(node => ts.isFunctionDeclaration(node) || ts.isVariableStatement(node))
        .map(node => node.getText(file)).join('\n');
    const config = await evaluate(`(async () => { ${code}; return config; })()`, {
        ...sdk, createHash, process: { env: { ARCHON_SOL_NETWORK: 'devnet' } },
    });
    expect(config.registryAddress).toBe(registryAddress);
});

it('derives the existing wallet address and produces a usable async signer', async () => {
    const keypair = await deriveKeypair(mnemonic, "m/44'/501'/0'/0'");
    expect(keypair.publicKey.toBase58()).toBe(walletAddress);
    // The same key as deriving the path by hand from the BIP-39 seed.
    const seed = mnemonicToSeedSync(mnemonic);
    const expected = await sdk.Keypair.fromSeed(derivePath("m/44'/501'/0'/0'", seed.toString('hex')).key);
    expect(keypair.publicKey.toBase58()).toBe(expected.publicKey.toBase58());
    const message = Buffer.from('Archon Solana v3 regression');
    const signature = await keypair.signBytes(message);
    expect(await keypair.verifySignature(signature, message)).toBe(true);
});

describe('helpers', () => {
    it('labels transaction routes without their ID', () => {
        expect(normalizePath('/api/v1/wallet/transaction/abc123')).toBe('/api/v1/wallet/transaction/:txid');
        expect(normalizePath('/api/v1/wallet/balance')).toBe('/api/v1/wallet/balance');
    });

    it('hashes a batch DID, converts lamports and builds the memo', () => {
        const did = 'did:cid:batch';
        expect(batchHashForDid(did)).toBe(`0x${createHash('sha256').update(did).digest('hex')}`);
        expect(lamportsToSol(1_500_000_000n)).toBe(1.5);
        expect(buildMemo(did, '0xab', 3)).toBe(`ARCHON_BATCH_V1:${JSON.stringify({ batchHash: '0xab', batchDid: did, opCount: 3 })}`);
    });

    it('refuses an RPC integer beyond the safe range', () => {
        expect(rpcNumber(42n)).toBe(42);
        expect(() => rpcNumber(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow(RangeError);
    });

    it('derives each registry signer from its chain and memo program', async () => {
        expect((await defaultRegistryKeypair({ chain: 'SOL:devnet', memoProgramId })).publicKey.toBase58()).toBe(registryAddress);
        expect((await defaultRegistryKeypair({ chain: 'SOL:mainnet-beta', memoProgramId })).publicKey.toBase58()).toBe(mainnetRegistryAddress);
    });
});

describe('requireAdminKey', () => {
    function run(adminApiKey: string | undefined, header: string | string[] | undefined) {
        const res = { statusCode: 200, body: undefined as unknown };
        const response = {
            status(code: number) { res.statusCode = code; return this; },
            json(body: unknown) { res.body = body; return this; },
        };
        const next = jest.fn();
        createRequireAdminKey({ adminApiKey })({ headers: header === undefined ? {} : { [ARCHON_ADMIN_HEADER]: header } } as any, response as any, next);
        return { ...res, next };
    }

    it.each([
        ['no key configured', undefined, ADMIN_KEY, 403, 'Admin API key not configured'],
        ['no key sent', ADMIN_KEY, undefined, 401, 'Admin API key required'],
        ['a wrong key of the same length', ADMIN_KEY, 'test-admim', 401, 'Invalid admin API key'],
        ['a wrong key of another length', ADMIN_KEY, 'short', 401, 'Invalid admin API key'],
    ])('refuses %s', (_name, configured, sent, status, error) => {
        const result = run(configured, sent);
        expect(result.statusCode).toBe(status);
        expect(result.body).toEqual({ error });
        expect(result.next).not.toHaveBeenCalled();
    });

    it('accepts the right key, also as the first of several headers', () => {
        expect(run(ADMIN_KEY, ADMIN_KEY).next).toHaveBeenCalled();
        expect(run(ADMIN_KEY, [ADMIN_KEY, 'other']).next).toHaveBeenCalled();
    });
});

describe('fetchMnemonic', () => {
    async function keymaster() {
        const seen: { url?: string; key?: string | string[] }[] = [];
        const server = createServer((req, res) => {
            seen.push({ url: req.url, key: req.headers[ARCHON_ADMIN_HEADER] });
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ mnemonic }));
        });
        server.listen(0, '127.0.0.1');
        await new Promise(resolve => server.once('listening', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        return { url, seen, close: () => new Promise(resolve => server.close(resolve)) };
    }

    it('asks Keymaster for the mnemonic with the admin key', async () => {
        const km = await keymaster();
        try {
            expect(await createFetchMnemonic({ adminApiKey: ADMIN_KEY, keymasterURL: km.url })()).toBe(mnemonic);
            expect(await createFetchMnemonic({ keymasterURL: km.url })()).toBe(mnemonic);
            expect(km.seen).toEqual([
                { url: '/api/v1/wallet/mnemonic', key: ADMIN_KEY },
                { url: '/api/v1/wallet/mnemonic', key: undefined },
            ]);
        } finally {
            await km.close();
        }
    });
});

type Rpc = { method: string; params: any[] };
type Answer = unknown | ((params: any[]) => unknown);

const baseConfig: AppConfig = {
    network: 'devnet', chain: 'SOL:devnet', commitment: 'confirmed',
    memoProgramId, registryAddress, derivationPath: "m/44'/501'/0'/0'",
    rpcUrl: 'http://localhost:8899', keymasterURL: 'http://localhost:4226',
    adminApiKey: ADMIN_KEY, port: 0, metricsPort: 0,
};

function rpcError(code: number, message: string, data?: unknown) {
    return { error: { code, message, ...(data === undefined ? {} : { data }) } };
}

async function wallet(options: {
    config?: Partial<AppConfig>;
    fetchMnemonic?: () => Promise<string>;
} = {}) {
    const config = { ...baseConfig, ...options.config };
    const wireTransactions: string[] = [];
    const calls: Rpc[] = [];
    const signature = '1'.repeat(64);
    let slot = 150;
    let mnemonicFetches = 0;
    let keymasterMnemonic = mnemonic;
    let keymasterDown = false;
    const answers: Record<string, Answer> = {
        getVersion: { 'solana-core': '3.0.0', 'feature-set': 1 },
        getBalance: () => ({ context: { slot }, value: 1234567890 }),
        getSlot: () => slot,
        getLatestBlockhash: () => ({ context: { slot }, value: { blockhash: BLOCKHASH, lastValidBlockHeight: 200 } }),
        sendTransaction: (params: any[]) => { wireTransactions.push(params[0]); return signature; },
        requestAirdrop: signature,
        getSignatureStatuses: () => ({ context: { slot }, value: [{ slot, confirmations: null, err: null, confirmationStatus: 'finalized' }] }),
        getTransaction: null,
    };
    const connection = new sdk.Connection(config.rpcUrl, {
        commitment: config.commitment,
        fetch: async (_url: string, init: { body: string }) => {
            const rpc = JSON.parse(init.body);
            calls.push(rpc);
            if (!(rpc.method in answers)) {
                throw new Error(`Unexpected RPC method: ${rpc.method}`);
            }
            const answer = answers[rpc.method];
            const value = await (typeof answer === 'function' ? (answer as (params: any[]) => unknown)(rpc.params) : answer);
            if (value instanceof Error) {
                throw value;
            }
            const body = value && typeof value === 'object' && 'error' in value
                ? { jsonrpc: '2.0', id: rpc.id, ...value }
                : { jsonrpc: '2.0', id: rpc.id, result: value };
            return new Response(JSON.stringify(body));
        },
    });
    const fetchMnemonic = options.fetchMnemonic ?? (async () => {
        mnemonicFetches++;
        if (keymasterDown) {
            throw new Error('Keymaster unavailable');
        }
        return keymasterMnemonic;
    });
    const keys = new WalletKeys(fetchMnemonic, (value: string) => deriveKeypair(value, config.derivationPath));
    const registrySigner = await defaultRegistryKeypair(config);
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    const gauge = () => ({ value: undefined as number | undefined, set(value: number) { this.value = value; } });
    const metrics = {
        walletBalanceConfirmed: gauge(),
        walletSetupStatus: gauge(),
        walletSlotHeight: gauge(),
        walletSendsTotal: { counts: {} as Record<string, number>, inc({ status }: { status: string }) { this.counts[status] = (this.counts[status] ?? 0) + 1; } },
    };
    const intervals: { task: () => void; ms: number; unref: jest.Mock; cleared: boolean }[] = [];
    const timers: IntervalTimers = {
        setInterval(task, ms) {
            const handle = { task, ms, unref: jest.fn(), cleared: false };
            intervals.push(handle);
            return handle;
        },
        clearInterval(handle) {
            (handle as { cleared: boolean }).cleared = true;
        },
    };
    const sleeps: number[] = [];
    const service = createWalletService({
        config, connection, registrySigner, keys, logger: logger as unknown as Logger, metrics,
        serviceVersion: () => '1.2.3', serviceCommit: 'abcdef1', timers,
        sleep: async ms => { sleeps.push(ms); },
    });
    const app = express();
    readsJson(app);
    app.use('/api/v1', service.router);
    const api = request(app);
    return {
        service, config, metrics, logger, intervals, sleeps, calls, wireTransactions, signature, registrySigner, answers,
        get: (path: string) => api.get(`/api/v1/wallet/${path}`).set(ARCHON_ADMIN_HEADER, ADMIN_KEY),
        post: (path: string, body: object) => api.post(`/api/v1/wallet/${path}`).set(ARCHON_ADMIN_HEADER, ADMIN_KEY).send(body),
        raw: api,
        setSlot: (value: number) => { slot = value; },
        setMnemonic: (value: string) => { keymasterMnemonic = value; },
        setKeymasterDown: (down: boolean) => { keymasterDown = down; },
        fetches: () => mnemonicFetches,
        sent: () => wireTransactions.map(wire => sdk.Transaction.from(Buffer.from(wire, 'base64'))),
        methods: () => calls.map(call => call.method),
    };
}

describe('routes', () => {
    it('preserves wallet JSON contracts for bigint RPC responses', async () => {
        const h = await wallet();
        expect((await h.get('info').expect(200)).body).toEqual({
            address: walletAddress, balance: 1.23456789, balanceLamports: '1234567890', slot: 150,
            network: 'devnet', derivationPath: "m/44'/501'/0'/0'",
        });
        expect((await h.get('balance').expect(200)).body).toEqual({ balance: 1.23456789, balanceLamports: '1234567890', network: 'devnet' });
        expect((await h.get('address').expect(200)).body).toEqual({ address: walletAddress, network: 'devnet' });
        h.setSlot(Number.MAX_SAFE_INTEGER + 1);
        expect((await h.get('info').expect(500)).body.error).toMatch(/safe number range/);
    });

    it('reads JSON bodies and writes bigints as numbers', async () => {
        const app = express();
        readsJson(app);
        app.post('/echo', (req, res) => { res.json({ body: req.body, slot: 150n }); });
        expect((await request(app).post('/echo').send({ amount: 1 }).expect(200)).body).toEqual({ body: { amount: 1 }, slot: 150 });
        app.get('/large', (_req, res) => { res.json({ slot: BigInt(Number.MAX_SAFE_INTEGER) + 1n }); });
        await request(app).get('/large').expect(500);
    });

    it('answers the version without the admin key', async () => {
        const h = await wallet();
        expect((await h.raw.get('/api/v1/wallet/version').expect(200)).body).toEqual({ version: '1.2.3', commit: 'abcdef1' });
    });

    it.each(['setup', 'balance', 'address', 'info', 'airdrop', 'send', 'anchor', `transaction/${'1'.repeat(64)}`])(
        'refuses /wallet/%s without the admin key', async path => {
            const h = await wallet();
            const method = ['setup', 'airdrop', 'send', 'anchor'].includes(path) ? 'post' : 'get';
            await h.raw[method](`/api/v1/wallet/${path}`).expect(401);
            await h.raw[method](`/api/v1/wallet/${path}`).set(ARCHON_ADMIN_HEADER, 'wrong').expect(401);
            expect(h.calls).toEqual([]);
            expect(h.fetches()).toBe(0);
        });

    it.each(['balance', 'address', 'info'])('answers /wallet/%s with 500 when the keys cannot be fetched', async path => {
        const h = await wallet();
        h.setKeymasterDown(true);
        expect((await h.get(path).expect(500)).body).toEqual({ error: 'Keymaster unavailable' });
        expect(h.logger.error).toHaveBeenCalled();
    });

    it('answers /wallet/balance with 500 when the node fails', async () => {
        const h = await wallet();
        h.answers.getBalance = rpcError(-32603, 'Internal error');
        expect((await h.get('balance').expect(500)).body.error).toMatch(/Internal error/);
    });

    it('fetches the mnemonic once, and again only on /wallet/setup', async () => {
        const h = await wallet();
        for (let n = 0; n < 5; n++) {
            await h.get('balance').expect(200);
            expect((await h.get('info').expect(200)).body.address).toBe(walletAddress);
        }
        expect(h.fetches()).toBe(1);

        h.setMnemonic(otherMnemonic);
        const setup = await h.post('setup', {}).expect(200);
        expect(h.fetches()).toBe(2);
        expect(setup.body).toEqual({ ok: true, address: expect.any(String), network: 'devnet' });
        expect(setup.body.address).not.toBe(walletAddress);
        expect((await h.get('info').expect(200)).body.address).toBe(setup.body.address);
        expect(h.fetches()).toBe(2);
    });

    it('makes the wallet ready and starts the metrics once through /wallet/setup', async () => {
        const h = await wallet();
        expect(h.service.isReady()).toBe(false);
        await h.post('setup', {}).expect(200);
        await h.post('setup', {}).expect(200);
        expect(h.service.isReady()).toBe(true);
        expect(h.metrics.walletSetupStatus.value).toBe(1);
        expect(h.intervals.filter(each => each.ms === 60_000)).toHaveLength(1);
    });

    it('answers /wallet/setup with 500 and keeps the wallet not ready when Keymaster fails', async () => {
        const h = await wallet();
        h.setKeymasterDown(true);
        expect((await h.post('setup', {}).expect(500)).body).toEqual({ error: 'Keymaster unavailable' });
        expect(h.service.isReady()).toBe(false);
        expect(h.metrics.walletSetupStatus.value).toBeUndefined();
        expect(h.intervals).toEqual([]);
    });
});

describe('airdrop', () => {
    it('is refused on mainnet-beta before anything is fetched', async () => {
        const h = await wallet({ config: { network: 'mainnet-beta', chain: 'SOL:mainnet-beta' } });
        expect((await h.post('airdrop', { amount: 1 }).expect(400)).body).toEqual({ error: 'Airdrop is not available on mainnet-beta' });
        expect(h.fetches()).toBe(0);
        expect(h.calls).toEqual([]);
    });

    it.each([0, -1, 'x'])('refuses an amount of %p', async amount => {
        const h = await wallet();
        expect((await h.post('airdrop', { amount }).expect(400)).body).toEqual({ error: 'Missing or invalid "amount" (SOL)' });
        expect(h.methods()).not.toContain('requestAirdrop');
    });

    it('requests the amount in whole lamports, 1 SOL by default', async () => {
        const h = await wallet();
        expect((await h.post('airdrop', { amount: 0.0000000015 }).expect(200)).body).toEqual({ txid: h.signature, signature: h.signature, network: 'devnet' });
        await h.post('airdrop', {}).expect(200);
        expect(h.calls.filter(call => call.method === 'requestAirdrop').map(call => call.params)).toEqual([
            [walletAddress, 1, { commitment: 'confirmed' }],
            [walletAddress, 1_000_000_000, { commitment: 'confirmed' }],
        ]);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ success: 2 });
    });

    it('answers 500 and counts a failure when the faucet refuses', async () => {
        const h = await wallet();
        h.answers.requestAirdrop = rpcError(-32603, 'airdrop request limit reached');
        expect((await h.post('airdrop', { amount: 1 }).expect(500)).body.error).toMatch(/airdrop request limit reached/);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ failed: 1 });
    });
});

describe('send', () => {
    it('signs a transfer from the wallet with the latest blockhash and no fee instructions', async () => {
        const h = await wallet();
        const sent = await h.post('send', { to: registryAddress, amount: 0.001 }).expect(200);
        expect(sent.body).toEqual({ txid: h.signature, signature: h.signature, network: 'devnet' });
        const [transfer] = h.sent();
        expect(await transfer.verifySignatures()).toBe(true);
        expect(transfer.feePayer.toBase58()).toBe(walletAddress);
        expect(transfer.signatures.map((each: { publicKey: { toBase58(): string } }) => each.publicKey.toBase58())).toEqual([walletAddress]);
        expect(transfer.recentBlockhash).toBe(BLOCKHASH);
        // The wallet sets no compute-unit price or limit, so the transfer pays
        // only the base fee.
        expect(transfer.instructions).toHaveLength(1);
        expect(sdk.SystemInstruction.decodeTransfer(transfer.instructions[0])).toEqual({
            fromPubkey: new sdk.PublicKey(walletAddress), toPubkey: new sdk.PublicKey(registryAddress), lamports: 1000000n,
        });
        expect(h.calls.find(call => call.method === 'sendTransaction')!.params[1]).toMatchObject({
            encoding: 'base64', preflightCommitment: 'confirmed',
        });
        expect(h.metrics.walletSendsTotal.counts).toEqual({ success: 1 });
    });

    it('rounds the amount down to whole lamports', async () => {
        const h = await wallet();
        await h.post('send', { to: registryAddress, amount: 0.0000000019 }).expect(200);
        expect(sdk.SystemInstruction.decodeTransfer(h.sent()[0].instructions[0]).lamports).toBe(1n);
    });

    it.each([
        [{ amount: 1 }, 'Missing or invalid "to" address'],
        [{ to: 7, amount: 1 }, 'Missing or invalid "to" address'],
        [{ to: registryAddress }, 'Missing or invalid "amount" (SOL)'],
        [{ to: registryAddress, amount: 0 }, 'Missing or invalid "amount" (SOL)'],
        [{ to: registryAddress, amount: '1' }, 'Missing or invalid "amount" (SOL)'],
    ])('refuses %j', async (body, error) => {
        const h = await wallet();
        expect((await h.post('send', body).expect(400)).body).toEqual({ error });
        expect(h.wireTransactions).toEqual([]);
        expect(h.metrics.walletSendsTotal.counts).toEqual({});
    });

    it('answers 500 for an address that is not a public key', async () => {
        const h = await wallet();
        expect((await h.post('send', { to: 'not-a-key', amount: 1 }).expect(500)).body.error).toMatch(/base58-encoded address/);
        expect(h.wireTransactions).toEqual([]);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ failed: 1 });
    });

    it('answers 500 with the node\'s reason for a wallet without the funds', async () => {
        const h = await wallet();
        h.answers.sendTransaction = rpcError(-32002, 'Transaction simulation failed: Attempt to debit an account but found no record of a prior credit.', {
            err: 'AccountNotFound', logs: [], accounts: null, unitsConsumed: 0, returnData: null,
        });
        const response = await h.post('send', { to: registryAddress, amount: 5 }).expect(500);
        expect(response.body.error).toMatch(/no record of a prior credit/);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ failed: 1 });
        expect(h.logger.error).toHaveBeenCalledWith(expect.anything(), 'Failed to send SOL');
    });

    it('answers 500 when the blockhash has expired', async () => {
        const h = await wallet();
        h.answers.sendTransaction = rpcError(-32002, 'Transaction simulation failed: Blockhash not found', {
            err: 'BlockhashNotFound', logs: [], accounts: null, unitsConsumed: 0, returnData: null,
        });
        expect((await h.post('send', { to: registryAddress, amount: 1 }).expect(500)).body.error).toMatch(/Blockhash not found/);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ failed: 1 });
    });

    it('answers 500 when the latest blockhash cannot be read', async () => {
        const h = await wallet();
        h.answers.getLatestBlockhash = rpcError(-32603, 'Internal error');
        expect((await h.post('send', { to: registryAddress, amount: 1 }).expect(500)).body.error).toMatch(/Internal error/);
        expect(h.wireTransactions).toEqual([]);
    });
});

describe('anchor', () => {
    it('signs a memo attested by the registry signer and the wallet', async () => {
        const h = await wallet();
        const batchDid = 'did:cid:test';
        const anchor = await h.post('anchor', { batchDid, opCount: 2 }).expect(200);
        expect(anchor.body).toEqual({ txid: h.signature, signature: h.signature, batchHash: batchHashForDid(batchDid), network: 'devnet' });
        const [memo] = h.sent();
        expect(await memo.verifySignatures()).toBe(true);
        expect(memo.feePayer.toBase58()).toBe(walletAddress);
        expect(memo.signatures.map((each: { publicKey: { toBase58(): string } }) => each.publicKey.toBase58()).sort())
            .toEqual([walletAddress, registryAddress].sort());
        expect(h.registrySigner.publicKey.toBase58()).toBe(registryAddress);
        expect(memo.instructions).toHaveLength(1);
        expect(memo.instructions[0].programId.toBase58()).toBe(memoProgramId);
        expect(memo.instructions[0].keys).toEqual([
            { pubkey: new sdk.PublicKey(registryAddress), isSigner: true, isWritable: false },
        ]);
        expect(Buffer.from(memo.instructions[0].data).toString('utf8')).toBe(
            `ARCHON_BATCH_V1:${JSON.stringify({ batchHash: anchor.body.batchHash, batchDid, opCount: 2 })}`,
        );
        expect(h.metrics.walletSendsTotal.counts).toEqual({ success: 1 });
    });

    it('keeps a well-formed batch hash and replaces a malformed one', async () => {
        const h = await wallet();
        const given = `0x${'ab'.repeat(32)}`;
        expect((await h.post('anchor', { batchDid: 'did:cid:a', batchHash: given, opCount: 1 }).expect(200)).body.batchHash).toBe(given);
        expect((await h.post('anchor', { batchDid: 'did:cid:a', batchHash: '0x12', opCount: 1 }).expect(200)).body.batchHash)
            .toBe(batchHashForDid('did:cid:a'));
    });

    it.each([-1, 1.5, '3', undefined])('writes an op count of %p as 0', async opCount => {
        const h = await wallet();
        await h.post('anchor', { batchDid: 'did:cid:a', opCount }).expect(200);
        expect(JSON.parse(Buffer.from(h.sent()[0].instructions[0].data).toString('utf8').slice('ARCHON_BATCH_V1:'.length)).opCount).toBe(0);
    });

    it.each([undefined, 7, 'did:web:example.com'])('refuses a batch DID of %p', async batchDid => {
        const h = await wallet();
        expect((await h.post('anchor', { batchDid }).expect(400)).body).toEqual({ error: 'Missing or invalid "batchDid"' });
        expect(h.wireTransactions).toEqual([]);
    });

    it('refuses a memo over 256 bytes', async () => {
        const h = await wallet();
        const batchDid = `did:cid:${'a'.repeat(160)}`;
        expect(Buffer.byteLength(buildMemo(batchDid, batchHashForDid(batchDid), 0))).toBeGreaterThan(256);
        expect((await h.post('anchor', { batchDid }).expect(400)).body).toEqual({ error: 'Archon memo exceeds 256 byte limit' });
        expect(h.fetches()).toBe(0);
    });

    it('answers 500 and counts a failure when the broadcast is refused', async () => {
        const h = await wallet();
        h.answers.sendTransaction = rpcError(-32002, 'Transaction simulation failed: Error processing Instruction 0: insufficient funds for fee', {
            err: 'InsufficientFundsForFee', logs: [], accounts: null, unitsConsumed: 0, returnData: null,
        });
        expect((await h.post('anchor', { batchDid: 'did:cid:a' }).expect(500)).body.error).toMatch(/Insufficient funds for fee/);
        expect(h.metrics.walletSendsTotal.counts).toEqual({ failed: 1 });
        expect(h.logger.error).toHaveBeenCalledWith(expect.anything(), 'Failed to anchor batch');
    });
});

describe('transaction', () => {
    function stored(slot: number, blockTime: number | null) {
        return {
            slot, blockTime, meta: null,
            transaction: {
                signatures: ['1'.repeat(64)],
                message: {
                    accountKeys: [walletAddress], recentBlockhash: BLOCKHASH, instructions: [],
                    header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0 },
                },
            },
        };
    }

    it('reports a confirmed status and its error', async () => {
        const h = await wallet();
        expect((await h.get(`transaction/${h.signature}`).expect(200)).body).toEqual({
            txid: h.signature, signature: h.signature, confirmations: 1, confirmationStatus: 'finalized',
            err: null, slot: 150, network: 'devnet',
        });
        h.answers.getSignatureStatuses = { context: { slot: 150 }, value: [{ slot: 150, confirmations: null, err: { InstructionError: [0, { Custom: 1 }] }, confirmationStatus: 'confirmed' }] };
        expect((await h.get(`transaction/${h.signature}`).expect(200)).body).toMatchObject({
            confirmations: 1, confirmationStatus: 'confirmed', err: { InstructionError: [0, { Custom: 1 }] },
        });
    });

    it('reports a processed transaction as unconfirmed', async () => {
        const h = await wallet();
        h.answers.getSignatureStatuses = { context: { slot: 150 }, value: [{ slot: 149, confirmations: 0, err: null, confirmationStatus: 'processed' }] };
        expect((await h.get(`transaction/${h.signature}`).expect(200)).body).toMatchObject({ confirmations: 0, slot: 149 });
    });

    it('falls back to the stored transaction when the status has expired', async () => {
        const h = await wallet();
        h.answers.getSignatureStatuses = { context: { slot: 150 }, value: [null] };
        h.answers.getTransaction = stored(140, 1700000000);
        expect((await h.get(`transaction/${h.signature}`).expect(200)).body).toEqual({
            txid: h.signature, signature: h.signature, confirmations: 0, slot: 140, blockTime: 1700000000, network: 'devnet',
        });
        h.answers.getTransaction = stored(140, null);
        expect((await h.get(`transaction/${h.signature}`).expect(200)).body.blockTime).toBeNull();
    });

    it('answers 404 when neither the status nor the transaction is found', async () => {
        const h = await wallet();
        h.answers.getSignatureStatuses = { context: { slot: 150 }, value: [null] };
        expect((await h.get(`transaction/${h.signature}`).expect(404)).body).toEqual({ error: 'Transaction not found' });
    });

    // web3.js leaves out `finalized`, which is the node's default.
    it.each([
        ['confirmed', 'confirmed'],
        ['processed', 'confirmed'],
        ['finalized', undefined],
    ])('reads the transaction at %s commitment with commitment %p', async (commitment, sent) => {
        const h = await wallet({ config: { commitment: commitment as AppConfig['commitment'] } });
        await h.get(`transaction/${h.signature}`).expect(200);
        const params = h.calls.find(call => call.method === 'getTransaction')!.params[1];
        expect(params.maxSupportedTransactionVersion).toBe(0);
        expect(params.commitment).toBe(sent);
        expect(h.calls.find(call => call.method === 'getSignatureStatuses')!.params[1]).toEqual({ searchTransactionHistory: true });
    });

    it('answers 500 when the node fails', async () => {
        const h = await wallet();
        h.answers.getTransaction = rpcError(-32603, 'Internal error');
        expect((await h.get(`transaction/${h.signature}`).expect(500)).body.error).toMatch(/Internal error/);
    });
});

describe('setUp', () => {
    it('makes the wallet ready on the first attempt and starts the metrics', async () => {
        const h = await wallet();
        await h.service.setUp();
        expect(h.service.isReady()).toBe(true);
        expect(h.metrics.walletSetupStatus.value).toBe(1);
        expect(h.sleeps).toEqual([]);
        expect(h.intervals.map(each => each.ms)).toEqual([60_000]);
        expect(h.logger.info).toHaveBeenCalledWith({ address: walletAddress, network: 'devnet' }, 'Solana wallet ready');
        await new Promise(resolve => setImmediate(resolve));
        expect(h.metrics.walletBalanceConfirmed.value).toBe(1.23456789);
        expect(h.metrics.walletSlotHeight.value).toBe(150);
    });

    it('retries every 10 s while the node is down, then succeeds', async () => {
        const h = await wallet();
        let failures = 3;
        h.answers.getVersion = () => (failures-- > 0 ? rpcError(-32603, 'Node is starting') : { 'solana-core': '3.0.0', 'feature-set': 1 });
        await h.service.setUp();
        expect(h.sleeps).toEqual([10000, 10000, 10000]);
        expect(h.logger.warn).toHaveBeenCalledTimes(3);
        expect(h.logger.warn.mock.calls[0][0]).toMatch(/^Wallet setup attempt 1\/12 failed: .*Node is starting.*\. Retrying in 10s\.\.\.$/);
        expect(h.service.isReady()).toBe(true);
    });

    it('starts without a wallet after 12 attempts and retries every 30 s until setup succeeds', async () => {
        const h = await wallet();
        h.setKeymasterDown(true);
        await h.service.setUp();
        expect(h.sleeps).toHaveLength(11);
        expect(h.logger.error).toHaveBeenCalledWith(expect.anything(), 'Wallet setup failed after retries, starting without wallet');
        expect(h.service.isReady()).toBe(false);
        expect(h.metrics.walletSetupStatus.value).toBe(0);
        expect(h.intervals.map(each => each.ms)).toEqual([30000]);
        const [retry] = h.intervals;
        expect(retry.unref).toHaveBeenCalled();

        await retry.task();
        expect(h.service.isReady()).toBe(false);
        expect(retry.cleared).toBe(false);
        expect(h.logger.debug).toHaveBeenCalledWith(expect.anything(), 'Wallet setup still failing');

        h.setKeymasterDown(false);
        await retry.task();
        expect(h.service.isReady()).toBe(true);
        expect(h.metrics.walletSetupStatus.value).toBe(1);
        expect(retry.cleared).toBe(true);
        expect(h.intervals.map(each => each.ms)).toEqual([30000, 60_000]);
    });

    it('runs one retry at a time', async () => {
        const h = await wallet();
        h.setKeymasterDown(true);
        await h.service.setUp();
        const before = h.fetches();
        h.setKeymasterDown(false);
        let release!: () => void;
        let entered!: () => void;
        const reached = new Promise<'entered'>(resolve => { entered = () => resolve('entered'); });
        h.answers.getVersion = () => {
            entered();
            return new Promise(resolve => { release = () => resolve(null); }).then(() => ({ 'solana-core': '3.0.0', 'feature-set': 1 }));
        };
        const [retry] = h.intervals;
        const first = Promise.resolve(retry.task() as unknown as Promise<void>);
        // A retry that returned without reaching the node fails here.
        expect(await Promise.race([reached, first.then(() => 'returned')])).toBe('entered');
        await retry.task();
        expect(h.fetches()).toBe(before + 1);
        release();
        await first;
        expect(h.service.isReady()).toBe(true);
    });

    it('does not start the metrics twice when setup is repeated by the route', async () => {
        const h = await wallet();
        await h.service.setUp();
        await h.post('setup', {}).expect(200);
        h.service.startMetrics();
        expect(h.intervals.filter(each => each.ms === 60_000)).toHaveLength(1);
    });
});

describe('updateMetrics', () => {
    it('keeps the last values and logs at debug when the node fails', async () => {
        const h = await wallet();
        await h.service.updateMetrics();
        expect(h.metrics.walletBalanceConfirmed.value).toBe(1.23456789);
        h.answers.getSlot = rpcError(-32603, 'Internal error');
        h.setSlot(151);
        await expect(h.service.updateMetrics()).resolves.toBeUndefined();
        expect(h.metrics.walletSlotHeight.value).toBe(150);
        expect(h.logger.debug).toHaveBeenCalledWith(expect.anything(), 'Metrics update failed');
    });
});

describe('keeping the RPC key out of logs', () => {
    it('logs the RPC URL at startup without its key', () => {
        const rpcUrl = 'https://solana-mainnet.g.alchemy.com/v2/SECRETKEY123';
        const lines: string[] = [];
        const logger = createLogger([rpcUrl], { write: (line: string) => { lines.push(line); } });

        logStartup(logger, { ...baseConfig, rpcUrl });

        expect(lines.join('')).toContain('RPC: https://solana-mainnet.g.alchemy.com/…');
        expect(lines.join('')).not.toContain('SECRETKEY123');
    });
});
