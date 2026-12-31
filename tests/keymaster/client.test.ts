import nock from 'nock';
import { Readable } from 'node:stream';
import KeymasterClient from '@didcid/clients/keymaster';
import { ExpectedExceptionError } from '@didcid/common/errors';
import {Seed, WalletEncFile, WalletFile} from "@didcid/keymaster/types";
import type { PollConfig } from "@didcid/clients/keymaster-types";

// nock patches the http module and the global Headers class, which every test
// file shares. Restoring them lets this file's module graph be collected.
afterAll(() => {
    nock.restore();
});

const KeymasterURL = 'http://keymaster.org';
const ServerError = { message: 'Server error' };
const Endpoints = {
    version: '/api/v1/version',
    ready: '/api/v1/ready',
    wallet: '/api/v1/wallet',
    wallet_new: '/api/v1/wallet/new',
    wallet_backup: '/api/v1/wallet/backup',
    wallet_recover: '/api/v1/wallet/recover',
    wallet_check: '/api/v1/wallet/check',
    wallet_fix: '/api/v1/wallet/fix',
    wallet_mnemonic: '/api/v1/wallet/mnemonic',
    wallet_passphrase: '/api/v1/wallet/passphrase',
    registries: '/api/v1/registries',
    capabilities: '/api/v1/capabilities',
    ids: '/api/v1/ids',
    ids_current: '/api/v1/ids/current',
    keys_rotate: '/api/v1/keys/rotate',
    keys_assertion: '/api/v1/keys/assertion',
    keys_verify: '/api/v1/keys/verify',
    keys_encrypt_message: '/api/v1/keys/encrypt/message',
    keys_decrypt_message: '/api/v1/keys/decrypt/message',
    keys_encrypt_json: '/api/v1/keys/encrypt/json',
    keys_decrypt_json: '/api/v1/keys/decrypt/json',
    aliases: '/api/v1/aliases',
    addresses: '/api/v1/addresses',
    didcomm: '/api/v1/didcomm',
    nostr: '/api/v1/nostr',
    nostr_import: '/api/v1/nostr/import',
    nostr_nsec: '/api/v1/nostr/nsec',
    nostr_sign: '/api/v1/nostr/sign',
    did: '/api/v1/did',
    assets: '/api/v1/assets',
    challenge: '/api/v1/challenge',
    response: '/api/v1/response',
    response_verify: '/api/v1/response/verify',
    groups: '/api/v1/groups',
    schemas: '/api/v1/schemas',
    agents: '/api/v1/agents',
    credentials: '/api/v1/credentials',
    credentials_bind: '/api/v1/credentials/bind',
    credentials_held: '/api/v1/credentials/held',
    credentials_issued: '/api/v1/credentials/issued',
    templates: '/api/v1/templates',
    templates_poll: '/api/v1/templates/poll',
    polls: '/api/v1/polls',
    images: '/api/v1/images',
    files: '/api/v1/files',
    vaults: `/api/v1/vaults`,
    dmail: '/api/v1/dmail',
    notices: '/api/v1/notices',
    export_wallet_encrypted: '/api/v1/export/wallet/encrypted',
    lightning: '/api/v1/lightning',
    lightning_balance: '/api/v1/lightning/balance',
    lightning_invoice: '/api/v1/lightning/invoice',
    lightning_pay: '/api/v1/lightning/pay',
    lightning_payment: '/api/v1/lightning/payment',
    lightning_decode: '/api/v1/lightning/decode',
    lightning_publish: '/api/v1/lightning/publish',
    lightning_unpublish: '/api/v1/lightning/unpublish',
    lightning_zap: '/api/v1/lightning/zap',
    lightning_payments: '/api/v1/lightning/payments',
    cashu: '/api/v1/cashu',
};

const mockConsole = {
    log: () => { },
    error: () => { },
    time: () => { },
    timeEnd: () => { },
}

const mockCredential = {
    "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://www.w3.org/ns/credentials/examples/v2"
    ],
    "type": [
        "VerifiableCredential",
        // eslint-disable-next-line sonarjs/no-duplicate-string
        "did:cid:z3v8AuacbUAvrNRex7q3dm2HJU5hQSpSp7YEcaCUcX1vhCfk5EY"
    ],
    // eslint-disable-next-line sonarjs/no-duplicate-string
    "issuer": "did:cid:z3v8AuaUaK93ip2KsM5KGsWXWqgXFSNQxRkcMReXe4LheX5CkHe",
    "validFrom": "2025-03-28T10:57:47.055Z",
    "credentialSubject": {
        "id": "did:cid:z3v8AuaUaK93ip2KsM5KGsWXWqgXFSNQxRkcMReXe4LheX5CkHe"
    },
    "credential": {
        "email": "TBD"
    }
};

async function* mockStream(...chunks: string[]) {
    for (const chunk of chunks) {
        yield Buffer.from(chunk);
    }
}

describe('getVersion', () => {
    const mockVersion = { version: '0.6.0', commit: 'abc123' };

    it('should return version info', async () => {
        nock(KeymasterURL)
            .get(Endpoints.version)
            .reply(200, mockVersion);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const version = await keymaster.getVersion();

        expect(version).toStrictEqual(mockVersion);
    });

    it('should throw exception on getVersion server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.version)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getVersion();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('connect and custom headers', () => {
    it('should add and remove custom headers', async () => {
        const keymaster = new KeymasterClient() as any;

        keymaster.addCustomHeader('X-Test', 'value');
        expect(keymaster.axios.defaults.headers.common['X-Test']).toBe('value');

        keymaster.removeCustomHeader('X-Test');
        expect(keymaster.axios.defaults.headers.common['X-Test']).toBeUndefined();
    });

    it('should send admin api key header when configured', async () => {
        nock(KeymasterURL, {
            reqheaders: {
                'X-Archon-Admin-Key': 'secret-key',
            },
        })
            .get(Endpoints.version)
            .reply(200, { version: '0.6.0', commit: 'abc123' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL, apiKey: 'secret-key' });
        const version = await keymaster.getVersion();

        expect(version.version).toBe('0.6.0');
    });

    it('should rethrow non-HTTP errors unchanged', async () => {
        const keymaster = new KeymasterClient() as any;
        const boom = new Error('boom');
        keymaster.API = `${KeymasterURL}/api/v1`;
        keymaster.axios.get = async () => {
            throw boom;
        };

        await expect(keymaster.getVersion()).rejects.toBe(boom);
    });

    it('rethrows a request that got no answer without the request or its admin key', async () => {
        const keymaster = new KeymasterClient();
        // Nothing listens on port 1 of loopback, so the connection is refused.
        await keymaster.connect({ url: 'http://127.0.0.1:1', apiKey: 'secret-key' });
        const error = await keymaster.getVersion().then(() => undefined, (failure: unknown) => failure) as any;

        expect(error).toBeInstanceOf(Error);
        expect(error.code).toBe('ECONNREFUSED');
        expect(error.config).toBeUndefined();
        expect(error.request).toBeUndefined();
        expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain('secret-key');
    });
});

describe('isReady', () => {
    it('should return ready flag', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ready)
            .reply(200, { ready: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const isReady = await keymaster.isReady();

        expect(isReady).toBe(true);
    });

    it('should return false on server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ready)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const isReady = await keymaster.isReady();

        expect(isReady).toBe(false);
    });

    it('should wait until ready', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ready)
            .reply(200, { ready: true });

        const keymaster = await KeymasterClient.create({
            url: KeymasterURL,
            waitUntilReady: true,
            chatty: true,
            console: mockConsole
        });

        expect(keymaster != null).toBe(true);
    });

    it('reports readiness on stderr, leaving stdout to the CLI', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ready)
            .reply(200, { ready: true });
        const lines = { log: [] as unknown[], error: [] as unknown[] };

        await KeymasterClient.create({
            url: KeymasterURL,
            waitUntilReady: true,
            chatty: true,
            console: { ...mockConsole, log: (line: unknown) => lines.log.push(line), error: (line: unknown) => lines.error.push(line) },
        });

        expect(lines.log).toEqual([]);
        expect(lines.error).toHaveLength(2);
    });

    it('should timeout if not ready', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ready)
            .times(3)
            .reply(200, { ready: false });

        const keymaster = await KeymasterClient.create({
            url: KeymasterURL,
            waitUntilReady: true,
            intervalSeconds: 0.1,
            maxRetries: 2,
            chatty: false,
            becomeChattyAfter: 1,
            console: mockConsole
        });

        expect(keymaster != null).toBe(true);
    });
});

describe('loadWallet', () => {
    it('should return wallet', async () => {
        const mockWallet = { seed: 1 };

        nock(KeymasterURL)
            .get(Endpoints.wallet)
            .reply(200, { wallet: mockWallet });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const wallet = await keymaster.loadWallet();

        expect(wallet).toStrictEqual(mockWallet);
    });

    it('should throw exception on loadWallet server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.wallet)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.loadWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('saveWallet', () => {
    const mockWallet: WalletFile = { seed: {} as Seed, counter: 0, ids: {} };

    it('should save wallet', async () => {
        nock(KeymasterURL)
            .put(Endpoints.wallet)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.saveWallet(mockWallet);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on saveWallet server error', async () => {
        nock(KeymasterURL)
            .put(Endpoints.wallet)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.saveWallet(mockWallet);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('newWallet', () => {
    const mockWallet = { seed: 1 };

    it('should create a new wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_new)
            .reply(200, { wallet: mockWallet });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const wallet = await keymaster.newWallet();

        expect(wallet).toStrictEqual(mockWallet);
    });

    it('should throw exception on newWallet server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_new)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.newWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('backupWallet', () => {
    it('should backup wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_backup)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.backupWallet();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on backupWallet server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_backup)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.backupWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('recoverWallet', () => {
    const mockWallet = { seed: 1 };

    it('should recover wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_recover)
            .reply(200, { wallet: mockWallet });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const wallet = await keymaster.recoverWallet();

        expect(wallet).toStrictEqual(mockWallet);
    });

    it('should throw exception on recoverWallet server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_recover)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.recoverWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('checkWallet', () => {
    it('should check wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_check)
            .reply(200, { check: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const check = await keymaster.checkWallet();

        expect(check).toStrictEqual(true);
    });

    it('should throw exception on checkWallet server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_check)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.checkWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('fixWallet', () => {
    it('should fix wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_fix)
            .reply(200, { fix: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const fix = await keymaster.fixWallet();

        expect(fix).toStrictEqual(true);
    });

    it('should throw exception on fixWallet server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_fix)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.fixWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('decryptMnemonic', () => {
    const mockMnemonic = 'mock mnemonic phrase';

    it('should decrypt mnemonic', async () => {
        nock(KeymasterURL)
            .get(Endpoints.wallet_mnemonic)
            .reply(200, { mnemonic: mockMnemonic });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const mnemonic = await keymaster.decryptMnemonic();

        expect(mnemonic).toStrictEqual(mockMnemonic);
    });

    it('should throw exception on decryptMnemonic server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.wallet_mnemonic)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.decryptMnemonic();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('changePassphrase', () => {
    it('should change passphrase', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_passphrase)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.changePassphrase('new-passphrase');

        expect(ok).toBe(true);
    });

    it('should throw exception on changePassphrase server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.wallet_passphrase)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.changePassphrase('new-passphrase');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listRegistries', () => {
    const mockRegistries = ['local', 'hyperswarm'];

    it('should list registries', async () => {
        nock(KeymasterURL)
            .get(Endpoints.registries)
            .reply(200, { registries: mockRegistries });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const registries = await keymaster.listRegistries();

        expect(registries).toStrictEqual(mockRegistries);
    });

    it('should throw exception on listRegistries server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.registries)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listRegistries();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getCurrentId', () => {
    const mockCurrentId = 'mockCurrentId';

    it('should get current ID', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ids_current)
            .reply(200, { current: mockCurrentId });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const currentId = await keymaster.getCurrentId();

        expect(currentId).toStrictEqual(mockCurrentId);
    });

    it('should throw exception on getCurrentId server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ids_current)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getCurrentId();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('setCurrentId', () => {
    const mockName = 'mockName';

    it('should set current ID', async () => {
        nock(KeymasterURL)
            .put(Endpoints.ids_current)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.setCurrentId(mockName);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on setCurrentId server error', async () => {
        nock(KeymasterURL)
            .put(Endpoints.ids_current)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.setCurrentId(mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listIds', () => {
    const mockIds = ['id1', 'id2'];

    it('should list IDs', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ids)
            .reply(200, { ids: mockIds });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ids = await keymaster.listIds();

        expect(ids).toStrictEqual(mockIds);
    });

    it('should throw exception on listIds server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.ids)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listIds();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('rotateKeys', () => {
    it('should rotate keys', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_rotate)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.rotateKeys();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on rotateKeys server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_rotate)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.rotateKeys();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('encryptMessage', () => {
    const mockMessage = 'mockMessage';
    const mockReceiver = 'mockReceiver';
    const mockOptions = {};
    const mockDid = 'mockDid';

    it('should encrypt message', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_encrypt_message)
            .reply(200, { did: mockDid });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.encryptMessage(mockMessage, mockReceiver, mockOptions);

        expect(did).toStrictEqual(mockDid);
    });

    it('should throw exception on encryptMessage server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_encrypt_message)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.encryptMessage(mockMessage, mockReceiver, mockOptions);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('decryptMessage', () => {
    const mockDid = 'mockDid';
    const mockMessage = 'mockMessage';

    it('should decrypt message', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_decrypt_message)
            .reply(200, { message: mockMessage });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const message = await keymaster.decryptMessage(mockDid);

        expect(message).toStrictEqual(mockMessage);
    });

    it('should throw exception on decryptMessage server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_decrypt_message)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.decryptMessage(mockDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('encryptJSON', () => {
    const mockJSON = { key: 'value' };
    const mockReceiver = 'mockReceiver';
    const mockOptions = {};
    const mockDid = 'mockDid';

    it('should encrypt JSON', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_encrypt_json)
            .reply(200, { did: mockDid });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.encryptJSON(mockJSON, mockReceiver, mockOptions);

        expect(did).toStrictEqual(mockDid);
    });

    it('should throw exception on encryptJSON server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_encrypt_json)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.encryptJSON(mockJSON, mockReceiver, mockOptions);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('decryptJSON', () => {
    const mockDid = 'mockDid';
    const mockJSON = { key: 'value' };

    it('should decrypt JSON', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_decrypt_json)
            .reply(200, { json: mockJSON });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const json = await keymaster.decryptJSON(mockDid);

        expect(json).toStrictEqual(mockJSON);
    });

    it('should throw exception on decryptJSON server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_decrypt_json)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.decryptJSON(mockDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createId', () => {
    const mockName = 'mockName';
    const mockOptions = {};
    const mockDid = 'mockDid';

    it('should create ID', async () => {
        nock(KeymasterURL)
            .post(Endpoints.ids)
            .reply(200, { did: mockDid });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createId(mockName, mockOptions);

        expect(did).toStrictEqual(mockDid);
    });

    it('should throw exception on createId server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.ids)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createId(mockName, mockOptions);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeId', () => {
    const mockName = 'mockName';

    it('should remove ID', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.ids}/${mockName}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeId(mockName);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on removeId server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.ids}/${mockName}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeId(mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('renameId', () => {
    const mockOldName = 'mockOldName';
    const mockNewName = 'mockNewName';

    it('should rename ID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockOldName}/rename`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.renameId(mockOldName, mockNewName);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on renameId server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockOldName}/rename`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.renameId(mockOldName, mockNewName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('changeRegistry', () => {
    const mockName = 'mockName';
    const mockRegistry = 'hyperswarm';

    it('should change registry', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/change-registry`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.changeRegistry(mockName, mockRegistry);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on changeRegistry server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/change-registry`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.changeRegistry(mockName, mockRegistry);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('backupId', () => {
    const mockName = 'mockName';

    it('should backup ID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/backup`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.backupId(mockName);

        expect(ok).toStrictEqual(true);
    });

    it('should backup current ID', async () => {

        nock(KeymasterURL)
            .get(Endpoints.ids_current)
            .reply(200, { current: mockName });

        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/backup`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.backupId();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on backupId server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/backup`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.backupId(mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('recoverId', () => {
    const mockName = 'mockName';

    it('should recover ID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/recover`)
            .reply(200, { recovered: mockName });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.recoverId(mockName);

        expect(did).toStrictEqual(mockName);
    });

    it('should throw exception on recoverId server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.ids}/${mockName}/recover`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.recoverId(mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listAliases', () => {
    const mockAliases = ['name1', 'name2'];

    it('should list aliases', async () => {
        nock(KeymasterURL)
            .get(Endpoints.aliases)
            .reply(200, { aliases: mockAliases });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const aliases = await keymaster.listAliases();

        expect(aliases).toStrictEqual(mockAliases);
    });

    it('should throw exception on listAliases server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.aliases)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listAliases();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addAlias', () => {
    const mockAlias = 'mockAlias';
    const mockDID = 'mockDID';

    it('should add alias', async () => {
        nock(KeymasterURL)
            .post(Endpoints.aliases)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.addAlias(mockAlias, mockDID);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on addAlias server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.aliases)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            // @ts-expect-error Testing invalid usage, missing arg
            await keymaster.addAlias(mockAlias);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getAlias', () => {
    const mockAlias = 'mockAlias';
    const mockDID = 'mockDID';

    it('should get alias', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.aliases}/${mockAlias}`)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.getAlias(mockAlias);

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on getAlias server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.aliases}/${mockAlias}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getAlias(mockAlias);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeAlias', () => {
    const mockAlias = 'mockAlias';

    it('should remove alias', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.aliases}/${mockAlias}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeAlias(mockAlias);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on removeAlias server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.aliases}/${mockAlias}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeAlias(mockAlias);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listAddresses', () => {
    const mockAddresses = {
        'alice@archon.social': { added: '2026-04-04T13:00:00.000Z' },
    };

    it('should list addresses', async () => {
        nock(KeymasterURL)
            .get(Endpoints.addresses)
            .reply(200, { addresses: mockAddresses });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const addresses = await keymaster.listAddresses();

        expect(addresses).toStrictEqual(mockAddresses);
    });

    it('should throw exception on listAddresses server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.addresses)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listAddresses();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getAddress', () => {
    const mockDomain = 'archon.social';
    const mockAddress = {
        domain: 'archon.social',
        name: 'alice',
        address: 'alice@archon.social',
        added: '2026-04-04T13:00:00.000Z',
    };

    it('should get an address', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.addresses}/${encodeURIComponent(mockDomain)}`)
            .reply(200, { address: mockAddress });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const address = await keymaster.getAddress(mockDomain);

        expect(address).toStrictEqual(mockAddress);
    });

    it('should throw exception on getAddress server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.addresses}/${encodeURIComponent(mockDomain)}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getAddress(mockDomain);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importAddress', () => {
    const mockAddresses = {
        'alice@archon.social': { added: '2026-04-04T13:00:00.000Z' },
    };

    it('should import addresses', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.addresses}/import`)
            .reply(200, { addresses: mockAddresses });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const addresses = await keymaster.importAddress('archon.social');

        expect(addresses).toStrictEqual(mockAddresses);
    });

    it('should throw exception on importAddress server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.addresses}/import`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.importAddress('archon.social');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('checkAddress', () => {
    const mockAddress = 'alice@archon.social';

    it('should check address', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.addresses}/check/${encodeURIComponent(mockAddress)}`)
            .reply(200, { address: mockAddress, status: 'claimed', available: false, did: 'did:cid:alice' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.checkAddress(mockAddress);

        expect(result).toStrictEqual({ address: mockAddress, status: 'claimed', available: false, did: 'did:cid:alice' });
    });

    it('should throw exception on checkAddress server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.addresses}/check/${encodeURIComponent(mockAddress)}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.checkAddress(mockAddress);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addAddress', () => {
    const mockAddress = 'alice@archon.social';

    it('should add address', async () => {
        nock(KeymasterURL)
            .post(Endpoints.addresses)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.addAddress(mockAddress);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on addAddress server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.addresses)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addAddress(mockAddress);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeAddress', () => {
    const mockAddress = 'alice@archon.social';

    it('should remove address', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.addresses}/${encodeURIComponent(mockAddress)}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeAddress(mockAddress);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on removeAddress server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.addresses}/${encodeURIComponent(mockAddress)}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeAddress(mockAddress);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishAddress', () => {
    const mockAddress = 'alice@archon.social';

    it('should publish address', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.addresses}/publish`, (body: any) => body.address === mockAddress)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishAddress(mockAddress);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on publishAddress server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.addresses}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishAddress(mockAddress);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishAddress', () => {
    it('should unpublish address', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.addresses}/publish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishAddress();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on unpublishAddress server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.addresses}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishAddress();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getNodeCapabilities', () => {
    it('should return the node capability manifest', async () => {
        nock(KeymasterURL)
            .get(Endpoints.capabilities)
            .reply(200, { capabilities: { didcomm: true, lightning: false, names: true } });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const capabilities = await keymaster.getNodeCapabilities();

        expect(capabilities).toStrictEqual({ didcomm: true, lightning: false, names: true });
    });

    it('should return null when the node serves no manifest', async () => {
        nock(KeymasterURL)
            .get(Endpoints.capabilities)
            .reply(200, { capabilities: null });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const capabilities = await keymaster.getNodeCapabilities();

        expect(capabilities).toBeNull();
    });

    it('should throw exception on getNodeCapabilities server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.capabilities)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getNodeCapabilities();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishAssertionKey', () => {
    it('should publish the assertion key', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_assertion, (body: any) => body.name === 'Alice')
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishAssertionKey('Alice');

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on publishAssertionKey server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_assertion)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishAssertionKey();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishAssertionKey', () => {
    it('should unpublish the assertion key', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.keys_assertion)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishAssertionKey();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on unpublishAssertionKey server error', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.keys_assertion)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishAssertionKey();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishDidComm', () => {
    const mockEndpoint = 'https://relay.example/didcomm';

    it('should publish didcomm key agreement', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/publish`, (body: any) => body.endpoint === mockEndpoint)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishDidComm(mockEndpoint);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on publishDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishDidComm(mockEndpoint);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishDidComm', () => {
    it('should unpublish didcomm key agreement', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.didcomm}/publish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishDidComm();

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on unpublishDidComm server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.didcomm}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishDidComm();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('packDidComm', () => {
    it('should pack a didcomm message', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/pack`, (body: any) => body.to === 'did:test:bob')
            .reply(200, { packed: '{"protected":"x"}' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const packed = await keymaster.packDidComm({ type: 'https://x/1/msg', body: {} }, 'did:test:bob');

        expect(packed).toStrictEqual('{"protected":"x"}');
    });

    it('should throw exception on packDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/pack`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.packDidComm({ type: 'https://x/1/msg', body: {} }, 'did:test:bob');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpackDidComm', () => {
    it('should unpack a didcomm message', async () => {
        const result = { message: { body: { hi: 1 } }, metadata: { encrypted: true, authenticated: true, nonRepudiation: false } };
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/unpack`)
            .reply(200, { result });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const out = await keymaster.unpackDidComm('{"protected":"x"}');

        expect(out).toStrictEqual(result);
    });

    it('should throw exception on unpackDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/unpack`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpackDidComm('{"protected":"x"}');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('sendDidComm', () => {
    it('should send a didcomm message and return ids', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/send`, (body: any) => body.to === 'did:test:bob')
            .reply(200, { ids: ['id-1'] });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ids = await keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, 'did:test:bob');

        expect(ids).toStrictEqual(['id-1']);
    });

    it('should throw exception on sendDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/send`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.sendDidComm({ type: 'https://x/1/msg', body: {} }, 'did:test:bob');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('ackDidComm', () => {
    it('should acknowledge messages and return the count', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/ack`)
            .reply(200, { acknowledged: 2 });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const out = await keymaster.ackDidComm(['id-1', 'id-2']);

        expect(out).toBe(2);
    });

    it('should throw exception on ackDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/ack`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.ackDidComm(['id-1']);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('receiveDidComm', () => {
    it('should receive and return unpacked messages', async () => {
        const results = [{ message: { body: { hi: 1 } }, metadata: { encrypted: true, authenticated: true, nonRepudiation: false } }];
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/receive`)
            .reply(200, { results });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const out = await keymaster.receiveDidComm();

        expect(out).toStrictEqual(results);
    });

    it('should throw exception on receiveDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/receive`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.receiveDidComm();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('mediateDidComm', () => {
    it('should run the mediator relay and return counts', async () => {
        const result = { relayed: 2, skipped: 0 };
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/mediate`)
            .reply(200, { result });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const out = await keymaster.mediateDidComm();

        expect(out).toStrictEqual(result);
    });

    it('should throw exception on mediateDidComm server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.didcomm}/mediate`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.mediateDidComm();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addNostr', () => {
    const mockKeys = { npub: 'npub1test', nsec: 'nsec1test' };

    it('should add nostr keys', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr)
            .reply(200, mockKeys);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const keys = await keymaster.addNostr('alice');

        expect(keys).toStrictEqual(mockKeys);
    });

    it('should throw exception on addNostr server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addNostr('alice');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeNostr', () => {
    it('should remove nostr keys', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.nostr, { id: 'alice' })
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeNostr('alice');

        expect(ok).toBe(true);
    });

    it('should throw exception on removeNostr server error', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.nostr, { id: 'alice' })
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeNostr('alice');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importNostr', () => {
    const mockKeys = { npub: 'npub1test', pubkey: 'a'.repeat(64) };

    it('should import nostr keys', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_import)
            .reply(200, mockKeys);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const keys = await keymaster.importNostr('nsec1test', 'alice');

        expect(keys).toStrictEqual(mockKeys);
    });

    it('should throw exception on importNostr server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_import)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.importNostr('nsec1test', 'alice');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('exportNsec', () => {
    it('should export nsec', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_nsec)
            .reply(200, { nsec: 'nsec1test' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const nsec = await keymaster.exportNsec('alice');

        expect(nsec).toBe('nsec1test');
    });

    it('should throw exception on exportNsec server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_nsec)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.exportNsec('alice');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('signNostrEvent', () => {
    const mockEvent = { kind: 1, content: 'hello', tags: [], created_at: 1 };
    const signedEvent = { ...mockEvent, id: 'event-id', pubkey: 'pubkey', sig: 'sig' };

    it('should sign a nostr event', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_sign)
            .reply(200, signedEvent);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const event = await keymaster.signNostrEvent(mockEvent as any);

        expect(event).toStrictEqual(signedEvent);
    });

    it('should throw exception on signNostrEvent server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.nostr_sign)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.signNostrEvent(mockEvent as any);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resolveDID', () => {
    const mockDID = 'did:example:123456789abcdefghi';
    const mockDocument = { id: mockDID, publicKey: [] };

    it('should resolve DID', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.did}/${mockDID}`)
            .reply(200, { docs: mockDocument });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const document = await keymaster.resolveDID(mockDID);

        expect(document).toStrictEqual(mockDocument);
    });

    it('should resolve specified DID', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.did}/${mockDID}?confirm=true`)
            .reply(200, { docs: mockDocument });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const document = await keymaster.resolveDID(mockDID, { confirm: true });

        expect(document).toStrictEqual(mockDocument);
    });

    it('should throw exception on resolveDID server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.did}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.resolveDID(mockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('revokeDID', () => {
    const mockDID = 'did:example:1234567890abcdefghi';

    it('should revoke DID', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.did}/${mockDID}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.revokeDID(mockDID);

        expect(ok).toBe(true);
    });

    it('should throw exception on revokeDID server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.did}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.revokeDID(mockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateDID', () => {
    const mockDID = 'did:example:1234567890abcdefghi';
    const mockDoc = { didDocumentData: { schema: { title: 'Test Schema' } } };

    it('should update DID', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.did}/${mockDID}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateDID(mockDID, mockDoc);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateDID server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.did}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateDID(mockDID, mockDoc);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createAsset', () => {
    const mockAsset = { id: 'asset1', data: 'some data' };
    const mockDID = 'did:example:1234567890abcd';

    it('should create asset', async () => {
        nock(KeymasterURL)
            .post(Endpoints.assets)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createAsset(mockAsset);

        expect(did).toBe(mockDID);
    });

    it('should throw exception on createAsset server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.assets)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createAsset(mockAsset);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listRevocations', () => {
    const revocations = [{ did: 'did1', registry: 'BTC:mainnet', status: 'pending' }];

    it('should list revocations', async () => {
        nock(KeymasterURL)
            .get('/api/v1/revocations')
            .reply(200, { revocations });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.listRevocations()).toStrictEqual(revocations);
    });

    it('should name the owner asked for', async () => {
        nock(KeymasterURL)
            .get('/api/v1/revocations')
            .query({ owner: 'Alice' })
            .reply(200, { revocations });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.listRevocations('Alice')).toStrictEqual(revocations);
    });

    it('should throw exception on listRevocations server error', async () => {
        nock(KeymasterURL)
            .get('/api/v1/revocations')
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        await expect(keymaster.listRevocations()).rejects.toMatchObject({ message: ServerError.message });
    });
});

describe('grants', () => {
    const request = 'archon://auth?grant=did:cid:request';
    const grants = [{ did: 'did1', status: 'pending', grant: { v: 1, client: 'did:cid:client' }, registry: 'BTC:mainnet', created: true }];

    it('should create a grant from a request', async () => {
        nock(KeymasterURL)
            .post('/api/v1/grants', { request })
            .reply(200, { did: 'did1' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.createGrant(request)).toBe('did1');
    });

    it('should send the options of a grant, with an expiry removed as null', async () => {
        const options = { registry: 'ETH:mainnet', actions: ['example:tag'], expiresAt: null };

        nock(KeymasterURL)
            .post('/api/v1/grants', { request, options })
            .reply(200, { did: 'did1' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.createGrant(request, options)).toBe('did1');
    });

    it('should list grants, of the owner asked for', async () => {
        nock(KeymasterURL)
            .get('/api/v1/grants')
            .reply(200, { grants })
            .get('/api/v1/grants')
            .query({ owner: 'Alice' })
            .reply(200, { grants: [] });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.listGrants()).toStrictEqual(grants);
        expect(await keymaster.listGrants('Alice')).toStrictEqual([]);
    });

    it('should update a grant, with every core kind and no expiry as null', async () => {
        const changes = { actions: null, expiresAt: null };

        nock(KeymasterURL)
            .put('/api/v1/grants/did1', { changes })
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.updateGrant('did1', changes)).toBe(true);
    });

    it('should revoke a grant', async () => {
        nock(KeymasterURL)
            .delete('/api/v1/grants/did1')
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.revokeGrant('did1')).toBe(true);
    });

    it('should encode an alias with a slash as one path segment', async () => {
        nock(KeymasterURL)
            .put('/api/v1/grants/clients%2Fexample', { changes: { actions: ['example:tag'] } })
            .reply(200, { ok: true })
            .delete('/api/v1/grants/clients%2Fexample')
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.updateGrant('clients/example', { actions: ['example:tag'] })).toBe(true);
        expect(await keymaster.revokeGrant('clients/example')).toBe(true);
    });

    it('should throw exception on a grant server error', async () => {
        nock(KeymasterURL)
            .post('/api/v1/grants').reply(500, ServerError)
            .get('/api/v1/grants').reply(500, ServerError)
            .put('/api/v1/grants/did1').reply(500, ServerError)
            .delete('/api/v1/grants/did1').reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        await expect(keymaster.createGrant(request)).rejects.toMatchObject({ message: ServerError.message });
        await expect(keymaster.listGrants()).rejects.toMatchObject({ message: ServerError.message });
        await expect(keymaster.updateGrant('did1', { expiresAt: null })).rejects.toMatchObject({ message: ServerError.message });
        await expect(keymaster.revokeGrant('did1')).rejects.toMatchObject({ message: ServerError.message });
    });
});

describe('publishSite and unpublishSite', () => {
    it('should state and remove the current ID\'s site', async () => {
        nock(KeymasterURL)
            .post('/api/v1/site', { url: 'https://example.org/memepool' })
            .reply(200, { ok: true })
            .delete('/api/v1/site')
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.publishSite('https://example.org/memepool')).toBe(true);
        expect(await keymaster.unpublishSite()).toBe(true);
    });

    it('should throw exception on a site server error', async () => {
        nock(KeymasterURL)
            .post('/api/v1/site').reply(500, ServerError)
            .delete('/api/v1/site').reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        await expect(keymaster.publishSite('https://example.org')).rejects.toMatchObject({ message: ServerError.message });
        await expect(keymaster.unpublishSite()).rejects.toMatchObject({ message: ServerError.message });
    });
});

describe('listAssets', () => {
    const mockAssets = ['did1', 'did2', 'did3'];

    it('should list assets', async () => {
        nock(KeymasterURL)
            .get(Endpoints.assets)
            .reply(200, { assets: mockAssets });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const assets = await keymaster.listAssets();

        expect(assets).toStrictEqual(mockAssets);
    });

    it('should name the owner asked for', async () => {
        nock(KeymasterURL)
            .get(Endpoints.assets)
            .query({ owner: 'Alice' })
            .reply(200, { assets: mockAssets });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.listAssets('Alice')).toStrictEqual(mockAssets);
    });

    it('should throw exception on listAssets server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.assets)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listAssets();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('resolveAsset', () => {
    const mockAssetId = 'asset1';
    const mockAsset = { id: mockAssetId, data: 'some data' };

    it('should resolve asset', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.assets}/${mockAssetId}`)
            .reply(200, { asset: mockAsset });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const asset = await keymaster.resolveAsset(mockAssetId);

        expect(asset).toStrictEqual(mockAsset);
    });

    it('should throw exception on resolveAsset server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.assets}/${mockAssetId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.resolveAsset(mockAssetId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });

    it('should resolve asset with query options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.assets}/${mockAssetId}`)
            .query({ versionId: '1' })
            .reply(200, { asset: { ...mockAsset, versionId: '1' } });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const asset = await keymaster.resolveAsset(mockAssetId, { versionId: '1' } as any);

        expect(asset).toStrictEqual({ ...mockAsset, versionId: '1' });
    });
});

describe('mergeData', () => {
    const mockAssetId = 'asset1';
    const mockAsset = { id: mockAssetId, data: 'some data' };

    it('should resolve asset', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.assets}/${mockAssetId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.mergeData(mockAssetId, mockAsset);

        expect(ok).toBe(true);
    });

    it('should throw exception on mergeData server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.assets}/${mockAssetId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.mergeData(mockAssetId, mockAsset);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('cloneAsset', () => {
    const mockDID = 'did:example:123456789abcdef';
    const cloneDID = 'did:example:123456789clone';

    it('should clone asset', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.assets}/${mockDID}/clone`)
            .reply(200, { did: cloneDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.cloneAsset(mockDID);

        expect(did).toBe(cloneDID);
    });

    it('should throw exception on cloneAsset server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.assets}/${mockDID}/clone`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.cloneAsset(mockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('transferAsset', () => {
    const mockDID = 'did:example:124356789abcd';
    const controller = 'did:example:controller';

    it('should transfer asset', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.assets}/${mockDID}/transfer`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.transferAsset(mockDID, controller);

        expect(ok).toBe(true);
    });

    it('should throw exception on transferAsset server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.assets}/${mockDID}/transfer`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.transferAsset(mockDID, controller);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createChallenge', () => {
    const mockDID = 'did:mock:challenge';

    it('should create challenge', async () => {
        nock(KeymasterURL)
            .post(Endpoints.challenge)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createChallenge();

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on createChallenge server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.challenge)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createChallenge();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createResponse', () => {
    const mockChallenge = 'did:mock:challenge';
    const mockResponse = 'did:mock:response';

    it('should create response', async () => {
        nock(KeymasterURL)
            .post(Endpoints.response)
            .reply(200, { did: mockResponse });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createResponse(mockChallenge);

        expect(did).toStrictEqual(mockResponse);
    });

    it('should throw exception on createResponse server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.response)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createResponse(mockChallenge);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('verifyProof', () => {
    // The endpoint and the Python SDK's verify_proof both predate this client
    // method, so a service holding a KeymasterClient could not verify a proof
    // at all -- which is how Herald came to render published credentials
    // without checking any of them (#945).
    const mockCredential = { issuer: 'did:cid:issuer', proof: { verificationMethod: 'did:cid:issuer#key-1' } };

    it('should verify a proof', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_verify)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.verifyProof(mockCredential);

        expect(ok).toBe(true);
    });

    it('should report an unverified proof rather than throwing', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_verify)
            .reply(200, { ok: false });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.verifyProof(mockCredential)).toBe(false);
    });

    it('should throw exception on verifyProof server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.keys_verify)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.verifyProof(mockCredential);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('verifyResponse', () => {
    const mockResponse = 'mockResponse';
    const mockVerification = { verified: true };

    it('should verify response', async () => {
        nock(KeymasterURL)
            .post(Endpoints.response_verify)
            .reply(200, { verify: mockVerification });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const verification = await keymaster.verifyResponse(mockResponse);

        expect(verification).toStrictEqual(mockVerification);
    });

    it('should send historical selectors in the request body', async () => {
        const options = { versionTime: '2026-01-01T00:00:00Z', versionSequence: 2 };

        nock(KeymasterURL)
            .post(Endpoints.response_verify, { response: mockResponse, options })
            .reply(200, { verify: mockVerification });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const verification = await keymaster.verifyResponse(mockResponse, options);

        expect(verification).toStrictEqual(mockVerification);
    });

    it('should throw exception on verifyResponse server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.response_verify)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.verifyResponse(mockResponse);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createGroup', () => {
    const mockGroup = 'mockGroup';
    const mockDID = 'did:mock:group';

    it('should create group', async () => {
        nock(KeymasterURL)
            .post(Endpoints.groups)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createGroup(mockGroup);

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on createGroup server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.groups)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createGroup(mockGroup);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getGroup', () => {
    const mockGroupId = 'group1';
    const mockGroup = { id: mockGroupId, name: 'Test Group' };

    it('should get group', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.groups}/${mockGroupId}`)
            .reply(200, { group: mockGroup });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const group = await keymaster.getGroup(mockGroupId);

        expect(group).toStrictEqual(mockGroup);
    });

    it('should throw exception on getGroup server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.groups}/${mockGroupId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getGroup(mockGroupId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addGroupMember', () => {
    const mockGroupId = 'group1';
    const mockMember = 'member1';

    it('should add group member', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/add`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.addGroupMember(mockGroupId, mockMember);

        expect(ok).toBe(true);
    });

    it('should throw exception on addGroupMember server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/add`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addGroupMember(mockGroupId, mockMember);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeGroupMember', () => {
    const mockGroupId = 'group1';
    const mockMemberId = 'member1';

    it('should remove group member', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/remove`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeGroupMember(mockGroupId, mockMemberId);

        expect(ok).toStrictEqual(true);
    });

    it('should throw exception on removeGroupMember server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/remove`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeGroupMember(mockGroupId, mockMemberId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testGroup', () => {
    const mockGroupId = 'group1';
    const mockTestResult = { test: true };

    it('should test group', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/test`)
            .reply(200, mockTestResult);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testGroup(mockGroupId);

        expect(result).toBe(true);
    });

    it('should throw exception on testGroup server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.groups}/${mockGroupId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testGroup(mockGroupId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listGroups', () => {
    const mockGroups = ['group1', 'group2', 'group3'];

    it('should list groups', async () => {
        nock(KeymasterURL)
            .get(Endpoints.groups)
            .reply(200, { groups: mockGroups });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const groups = await keymaster.listGroups();

        expect(groups).toStrictEqual(mockGroups);
    });

    it('should list groups by owner', async () => {
        const mockOwner = 'owner1';
        nock(KeymasterURL)
            .get(`${Endpoints.groups}?owner=${mockOwner}`)
            .reply(200, { groups: mockGroups });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const groups = await keymaster.listGroups(mockOwner);

        expect(groups).toStrictEqual(mockGroups);
    });

    it('should throw exception on listGroups server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.groups)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listGroups();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createSchema', () => {
    const mockSchema = { id: 'schema1' };
    const mockDID = 'did:mock:schema';

    it('should create schema', async () => {
        nock(KeymasterURL)
            .post(Endpoints.schemas)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createSchema(mockSchema);

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on createSchema server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.schemas)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createSchema(mockSchema);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getSchema', () => {
    const mockSchemaId = 'schema1';
    const mockSchema = { id: mockSchemaId, name: 'Test Schema' };

    it('should get schema', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.schemas}/${mockSchemaId}`)
            .reply(200, { schema: mockSchema });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const schema = await keymaster.getSchema(mockSchemaId);

        expect(schema).toStrictEqual(mockSchema);
    });

    it('should throw exception on getSchema server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.schemas}/${mockSchemaId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getSchema(mockSchemaId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('setSchema', () => {
    const mockSchemaId = 'schema1';
    const mockSchema = { id: mockSchemaId, name: 'Test Schema' };

    it('should set schema', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.schemas}/${mockSchemaId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.setSchema(mockSchemaId, mockSchema);

        expect(ok).toBe(true);
    });

    it('should throw exception on setSchema server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.schemas}/${mockSchemaId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.setSchema(mockSchemaId, mockSchema);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testSchema', () => {
    const mockSchemaId = 'schema1';

    it('should test schema', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.schemas}/${mockSchemaId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testSchema(mockSchemaId);

        expect(result).toBe(true);
    });

    it('should throw exception on testSchema server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.schemas}/${mockSchemaId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testSchema(mockSchemaId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listSchemas', () => {
    const mockSchemas = ['schema1', 'schema2', 'schema3'];

    it('should list schemas', async () => {
        nock(KeymasterURL)
            .get(Endpoints.schemas)
            .reply(200, { schemas: mockSchemas });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const schemas = await keymaster.listSchemas();

        expect(schemas).toStrictEqual(mockSchemas);
    });

    it('should list schemas by owner', async () => {
        const mockOwner = 'owner1';
        nock(KeymasterURL)
            .get(`${Endpoints.schemas}?owner=${mockOwner}`)
            .reply(200, { schemas: mockSchemas });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const schemas = await keymaster.listSchemas(mockOwner);

        expect(schemas).toStrictEqual(mockSchemas);
    });

    it('should throw exception on listSchemas server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.schemas)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listSchemas();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createTemplate', () => {
    const mockTemplate = { id: 'schema1' };
    const mockDID = 'did:mock:schema';

    it('should create a template from the schema', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.schemas}/${mockDID}/template`)
            .reply(200, { template: mockTemplate });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const template = await keymaster.createTemplate(mockDID);

        expect(template).toStrictEqual(mockTemplate);
    });

    it('should throw exception on createTemplate server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.schemas}/${mockDID}/template`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createTemplate(mockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testAgent', () => {
    const mockAgentId = 'agent1';

    it('should test agent', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.agents}/${mockAgentId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testAgent(mockAgentId);

        expect(result).toBe(true);
    });

    it('should throw exception on testAgent server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.agents}/${mockAgentId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testAgent(mockAgentId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('bindCredential', () => {
    const credentialDID = 'did:cid:z3v8AuacbUAvrNRex7q3dm2HJU5hQSpSp7YEcaCUcX1vhCfk5EY';
    const userDID = 'did:cid:z3v8AuaUaK93ip2KsM5KGsWXWqgXFSNQxRkcMReXe4LheX5CkHe';

    it('should bind credential', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_bind)
            .reply(200, { credential: mockCredential });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const credential = await keymaster.bindCredential(userDID, { schema: credentialDID });

        expect(credential).toStrictEqual(mockCredential);
    });

    it('should throw exception on bindCredential server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_bind)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            // @ts-expect-error Testing invalid usage, missing args
            await keymaster.bindCredential();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('issueCredential', () => {
    const mockCredential = {
        "@context": [
            "https://www.w3.org/ns/credentials/v2",
            "https://www.w3.org/ns/credentials/examples/v2"
        ],
        "type": [
            "VerifiableCredential",
            "did:cid:z3v8AuacbUAvrNRex7q3dm2HJU5hQSpSp7YEcaCUcX1vhCfk5EY"
        ],
        "issuer": "did:cid:z3v8AuaUaK93ip2KsM5KGsWXWqgXFSNQxRkcMReXe4LheX5CkHe",
        "validFrom": "2025-03-28T10:57:47.055Z",
        "credentialSubject": {
            "id": "did:cid:z3v8AuaUaK93ip2KsM5KGsWXWqgXFSNQxRkcMReXe4LheX5CkHe"
        },
        "credential": {
            "email": "TBD"
        }
    };
    const mockDID = 'did:mock:credential';

    it('should issue credential', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_issued)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.issueCredential(mockCredential);

        expect(did).toBe(mockDID);
    });

    it('should throw exception on issueCredential server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_issued)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.issueCredential(mockCredential);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('sendCredential', () => {
    const mockCredential = 'mockCredential';
    const mockNotice = 'mockNotice';

    it('should send credential DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_issued}/${mockCredential}/send`)
            .reply(200, { did: mockNotice });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.sendCredential(mockCredential);

        expect(did).toBe(mockNotice);
    });

    it('should throw exception on sendCredential server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_issued}/${mockCredential}/send`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.sendCredential(mockCredential);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateCredential', () => {
    const mockCredentialId = 'cred1';

    it('should update credential', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_issued}/${mockCredentialId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateCredential(mockCredentialId, mockCredential);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateCredential server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_issued}/${mockCredentialId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateCredential(mockCredentialId, mockCredential);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listCredentials', () => {
    const mockCredentials = ['cred1', 'cred2', 'cred3'];

    it('should list credentials', async () => {
        nock(KeymasterURL)
            .get(Endpoints.credentials_held)
            .reply(200, { held: mockCredentials });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const credentials = await keymaster.listCredentials();

        expect(credentials).toStrictEqual(mockCredentials);
    });

    it('should throw exception on listCredentials server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.credentials_held)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listCredentials();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('acceptCredential', () => {
    const mockDID = 'did:mock:credential';

    it('should accept credential', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_held)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.acceptCredential(mockDID);

        expect(ok).toBe(true);
    });

    it('should throw exception on acceptCredential server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.credentials_held)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.acceptCredential(mockDID);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getCredential', () => {
    const mockCredentialId = 'cred1';
    const mockCredential = { id: mockCredentialId, data: 'some data' };

    it('should get credential', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.credentials_held}/${mockCredentialId}`)
            .reply(200, { credential: mockCredential });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const credential = await keymaster.getCredential(mockCredentialId);

        expect(credential).toStrictEqual(mockCredential);
    });

    it('should throw exception on getCredential server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.credentials_held}/${mockCredentialId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getCredential(mockCredentialId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeCredential', () => {
    const mockCredentialId = 'cred1';

    it('should remove credential', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.credentials_held}/${mockCredentialId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeCredential(mockCredentialId);

        expect(ok).toBe(true);
    });

    it('should throw exception on removeCredential server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.credentials_held}/${mockCredentialId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeCredential(mockCredentialId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishCredential', () => {
    const mockCredentialId = 'cred1';

    it('should publish credential', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_held}/${mockCredentialId}/publish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishCredential(mockCredentialId);

        expect(ok).toBe(true);
    });

    it('should throw exception on publishCredential server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_held}/${mockCredentialId}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishCredential(mockCredentialId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishCredential', () => {
    const mockCredentialId = 'cred1';

    it('should unpublish credential', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_held}/${mockCredentialId}/unpublish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishCredential(mockCredentialId);

        expect(ok).toBe(true);
    });

    it('should throw exception on unpublishCredential server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.credentials_held}/${mockCredentialId}/unpublish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishCredential(mockCredentialId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listIssued', () => {
    const mockCredentials = ['cred1', 'cred2', 'cred3'];

    it('should list issued credentials', async () => {
        nock(KeymasterURL)
            .get(Endpoints.credentials_issued)
            .reply(200, { issued: mockCredentials });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const issued = await keymaster.listIssued();

        expect(issued).toStrictEqual(mockCredentials);
    });

    it('should throw exception on listIssued server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.credentials_issued)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listIssued();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('revokeCredential', () => {
    const mockCredentialId = 'cred1';

    it('should revoke credential', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.credentials_issued}/${mockCredentialId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.revokeCredential(mockCredentialId);

        expect(ok).toBe(true);
    });

    it('should throw exception on revokeCredential server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.credentials_issued}/${mockCredentialId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.revokeCredential(mockCredentialId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('pollTemplate', () => {
    const mockTemplate = { id: 'template1', name: 'Test Template' };

    it('should get poll template', async () => {
        nock(KeymasterURL)
            .get(Endpoints.templates_poll)
            .reply(200, { template: mockTemplate });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const template = await keymaster.pollTemplate();

        expect(template).toStrictEqual(mockTemplate);
    });

    it('should throw exception on pollTemplate server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.templates_poll)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.pollTemplate();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createPoll', () => {
    // A v2 PollConfig. This fixture was still the v1 shape -- `type`, `version: 1`
    // and `roster` -- which the current API would reject; nock answers whatever
    // is sent, so nothing noticed.
    const mockPoll: PollConfig = {
        version: 2,
        name: "Test poll",
        description: "What is this poll about?",
        options: [
            "yes",
            "no",
            "abstain"
        ],
        deadline: "2025-04-04T10:06:49.417Z"
    };
    const mockDID = 'did:mock:poll';

    it('should create poll', async () => {
        nock(KeymasterURL)
            .post(Endpoints.polls)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createPoll(mockPoll);

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on createPoll server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.polls)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createPoll(mockPoll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getPoll', () => {
    const mockPollId = 'poll1';
    const mockPoll = { id: mockPollId, question: 'Test Poll' };

    it('should get poll', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}`)
            .reply(200, { poll: mockPoll });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const poll = await keymaster.getPoll(mockPollId);

        expect(poll).toStrictEqual(mockPoll);
    });

    it('should throw exception on getPoll server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getPoll(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testPoll', () => {
    const mockPollId = 'poll1';

    it('should test poll', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.testPoll(mockPollId);

        expect(ok).toBe(true);
    });

    it('should throw exception on testPoll server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testPoll(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listPolls', () => {
    const mockPolls = ['poll1', 'poll2'];

    it('should list polls', async () => {
        nock(KeymasterURL)
            .get(Endpoints.polls)
            .query({ owner: 'alice' })
            .reply(200, { polls: mockPolls });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const polls = await keymaster.listPolls('alice');

        expect(polls).toStrictEqual(mockPolls);
    });

    it('should throw exception on listPolls server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.polls)
            .query({ owner: 'alice' })
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listPolls('alice');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('viewPoll', () => {
    const mockPollId = 'poll1';
    const mockPoll = { id: mockPollId, question: 'Test Poll' };

    it('should view poll', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/view`)
            .reply(200, { poll: mockPoll });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const poll = await keymaster.viewPoll(mockPollId);

        expect(poll).toStrictEqual(mockPoll);
    });

    it('should throw exception on viewPoll server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/view`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.viewPoll(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('votePoll', () => {
    const mockPollId = 'poll1';
    const mockVote = 1;
    const mockDID = 'did:mock:vote';

    it('should vote on poll', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/vote`)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.votePoll(mockPollId, mockVote);

        expect(did).toStrictEqual(mockDID);
    });

    it('should throw exception on votePoll server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/vote`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.votePoll(mockPollId, mockVote);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('sendPoll', () => {
    it('should send poll', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/mockPoll/send`)
            .reply(200, { did: 'noticeDid' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.sendPoll('mockPoll');

        expect(did).toBe('noticeDid');
    });

    it('should throw exception on sendPoll server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/mockPoll/send`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.sendPoll('mockPoll');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('sendBallot', () => {
    it('should send ballot', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/ballot/send`)
            .reply(200, { did: 'noticeDid' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.sendBallot('ballotDid', 'pollDid');

        expect(did).toBe('noticeDid');
    });

    it('should throw exception on sendBallot server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/ballot/send`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.sendBallot('ballotDid', 'pollDid');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('viewBallot', () => {
    const mockBallot = { ballotDid: 'ballotDid', vote: 1 };

    it('should view ballot', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/ballot/ballotDid`)
            .reply(200, { ballot: mockBallot });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ballot = await keymaster.viewBallot('ballotDid');

        expect(ballot).toStrictEqual(mockBallot);
    });

    it('should throw exception on viewBallot server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/ballot/ballotDid`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.viewBallot('ballotDid');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updatePoll', () => {
    const mockBallot = "did:cid:z3v8AuaZUTzAPHj4oUwYqjHuhBr9HczoLsfT4hZtx4iBkpsFKbL";

    it('should update poll', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.polls}/update`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updatePoll(mockBallot);

        expect(ok).toBe(true);
    });

    it('should throw exception on updatePoll server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.polls}/update`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updatePoll(mockBallot);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishPoll', () => {
    const mockPollId = 'poll1';

    it('should publish poll', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/publish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishPoll(mockPollId);

        expect(ok).toBe(true);
    });

    it('should throw exception on publishPoll server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/publish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishPoll(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishPoll', () => {
    const mockPollId = 'poll1';

    it('should unpublish poll', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/unpublish`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishPoll(mockPollId);

        expect(ok).toBe(true);
    });

    it('should throw exception on unpublishPoll server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/unpublish`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishPoll(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addPollVoter', () => {
    const mockPollId = 'poll1';
    const mockMemberId = 'did:mock:voter';

    it('should add poll voter', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/voters`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.addPollVoter(mockPollId, mockMemberId);

        expect(ok).toBe(true);
    });

    it('should throw exception on addPollVoter server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.polls}/${mockPollId}/voters`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addPollVoter(mockPollId, mockMemberId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removePollVoter', () => {
    const mockPollId = 'poll1';
    const mockMemberId = 'did:mock:voter';

    it('should remove poll voter', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.polls}/${mockPollId}/voters/${mockMemberId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removePollVoter(mockPollId, mockMemberId);

        expect(ok).toBe(true);
    });

    it('should throw exception on removePollVoter server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.polls}/${mockPollId}/voters/${mockMemberId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removePollVoter(mockPollId, mockMemberId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listPollVoters', () => {
    const mockPollId = 'poll1';
    const mockVoters = { voter1: 'did:mock:v1', voter2: 'did:mock:v2' };

    it('should list poll voters', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/voters`)
            .reply(200, { voters: mockVoters });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const voters = await keymaster.listPollVoters(mockPollId);

        expect(voters).toStrictEqual(mockVoters);
    });

    it('should throw exception on listPollVoters server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.polls}/${mockPollId}/voters`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listPollVoters(mockPollId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createImage', () => {
    const mockImage = Buffer.from('image data');
    const mockDID = 'did:example:123456789abcd';

    it('should create an image asset', async () => {
        nock(KeymasterURL)
            .post(Endpoints.images)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createImage(mockImage);

        expect(did).toBe(mockDID);
    });

    it('should throw exception on createImage server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.images)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createImage(mockImage);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateImage', () => {
    const mockImage = Buffer.from('image data');
    const mockDID = 'did:example:923456789abcd';

    it('should create an image asset', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.images}/${mockDID}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateImage(mockDID, mockImage);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateImage server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.images}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateImage(mockDID, mockImage);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getImage', () => {
    const mockImageId = 'image1';
    const mockImageData = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    const mockMetadata = {
        file: { cid: 'mockCID', filename: 'image', type: 'image/png', bytes: 4 },
        image: { width: 100, height: 100 },
    };

    it('should get image', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.images}/${mockImageId}`)
            .reply(200, mockImageData, {
                'Content-Type': 'application/octet-stream',
                'X-Metadata': JSON.stringify(mockMetadata),
            });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.getImage(mockImageId);

        expect(result).toEqual({
            file: {
                ...mockMetadata.file,
                data: mockImageData,
            },
            image: mockMetadata.image,
        });
    });

    it('should throw exception on getImage server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.images}/${mockImageId}`)
            .reply(500, JSON.stringify(ServerError));

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getImage(mockImageId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testImage', () => {
    const mockImageId = 'image1';

    it('should test image', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.images}/${mockImageId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testImage(mockImageId);

        expect(result).toBe(true);
    });

    it('should throw exception on testImage server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.images}/${mockImageId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testImage(mockImageId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createFile', () => {
    const mockFile = Buffer.from('file data');
    const mockDID = 'did:example:123456789abcd';

    it('should create a file asset', async () => {
        nock(KeymasterURL)
            .post(Endpoints.files)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createFile(mockFile);

        expect(did).toBe(mockDID);
    });

    it('should throw exception on createFile server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.files)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createFile(mockFile);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createFileStream', () => {
    it('should create a streamed file asset', async () => {
        nock(KeymasterURL)
            .post(Endpoints.files, 'hello, world')
            .reply(200, { did: 'mockDid' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createFileStream(mockStream('hello', ', world'), { filename: 'file.txt' });

        expect(did).toBe('mockDid');
    });

    it('sends a Node stream as a stream, with no length given', async () => {
        nock(KeymasterURL)
            .post(Endpoints.files, 'hello, world')
            .matchHeader('content-length', (value: string | undefined) => value === undefined)
            .reply(200, { did: 'mockDid' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createFileStream(Readable.from([Buffer.from('hello'), Buffer.from(', world')]));

        expect(did).toBe('mockDid');
    });

    it('refuses a stream that yields something other than bytes, and sends nothing', async () => {
        async function* text() {
            yield 'hello';
        }
        const scope = nock(KeymasterURL)
            .post(Endpoints.files)
            .reply(200, { did: 'mockDid' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        await expect(keymaster.createFileStream(text() as unknown as AsyncIterable<Uint8Array>))
            .rejects.toThrow('a stream must yield Uint8Array chunks');
        expect(scope.isDone()).toBe(false);
        nock.cleanAll();
    });

    it('should throw exception on createFileStream server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.files)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createFileStream(mockStream('hello'), { filename: 'file.txt' });
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateFile', () => {
    const mockFile = Buffer.from('file data');
    const mockDID = 'did:example:923456789abcd';

    it('should update a file asset', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.files}/${mockDID}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateFile(mockDID, mockFile);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateFile server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.files}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateFile(mockDID, mockFile);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateFileStream', () => {
    const mockDID = 'did:example:923456789abcd';

    it('should update a streamed file asset', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.files}/${mockDID}`, 'hello, world')
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateFileStream(mockDID, mockStream('hello', ', world'), { filename: 'file.txt' });

        expect(ok).toBe(true);
    });

    it('should throw exception on updateFileStream server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.files}/${mockDID}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateFileStream(mockDID, mockStream('hello'), { filename: 'file.txt' });
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getFile', () => {
    const mockFileId = 'file1';
    const mockFileData = Buffer.from('hello world');
    const mockFileMeta = { cid: 'mockCID', bytes: 11, type: 'text/plain', filename: 'test.txt' };

    it('should get file', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.files}/${mockFileId}`)
            .reply(200, mockFileData, {
                'Content-Type': 'application/octet-stream',
                'X-Metadata': JSON.stringify(mockFileMeta),
            });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.getFile(mockFileId);

        expect(result).toEqual({
            ...mockFileMeta,
            data: mockFileData,
        });
    });

    it('should throw exception on getFile server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.files}/${mockFileId}`)
            .reply(500, JSON.stringify(ServerError));

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getFile(mockFileId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testFile', () => {
    const mockFileId = 'file1';

    it('should test file', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.files}/${mockFileId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testFile(mockFileId);

        expect(result).toBe(true);
    });

    it('should throw exception on testFile server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.files}/${mockFileId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testFile(mockFileId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createVault', () => {
    const mockDID = 'did:example:123456789gvault';

    it('should create a vault', async () => {
        nock(KeymasterURL)
            .post(Endpoints.vaults)
            .reply(200, { did: mockDID });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createVault();

        expect(did).toBe(mockDID);
    });

    it('should throw exception on createVault server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.vaults)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createVault();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getVault', () => {
    const mockVaultId = 'vault1';
    const mockVault = { salt: 'mockSalt', keys: {}, items: 'mockItems' };

    it('should get document', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}`)
            .reply(200, { vault: mockVault });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const vault = await keymaster.getVault(mockVaultId);

        expect(vault).toStrictEqual(mockVault);
    });

    it('should get vault with options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}?confirm=true`)
            .reply(200, { vault: mockVault });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const vault = await keymaster.getVault(mockVaultId, { confirm: true });

        expect(vault).toStrictEqual(mockVault);
    });

    it('should throw exception on getVault server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getVault(mockVaultId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('testVault', () => {
    const mockVaultId = 'vault2';

    it('should test vault', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/test`)
            .reply(200, { test: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.testVault(mockVaultId);

        expect(result).toBe(true);
    });

    it('should throw exception on testVault server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/test`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.testVault(mockVaultId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addVaultMember', () => {
    const mockVaultId = 'vault3';
    const mockMember = 'did:example:123456789member';

    it('should add vault member', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/members`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.addVaultMember(mockVaultId, mockMember);

        expect(result).toBe(true);
    });

    it('should throw exception on addVaultMember server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/members`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addVaultMember(mockVaultId, mockMember);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeVaultMember', () => {
    const mockVaultId = 'vault4';
    const mockMember = 'did:example:123456789member2';

    it('should remove vault member', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.vaults}/${mockVaultId}/members/${mockMember}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.removeVaultMember(mockVaultId, mockMember);

        expect(result).toBe(true);
    });

    it('should throw exception on removeVaultMember server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.vaults}/${mockVaultId}/members/${mockMember}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeVaultMember(mockVaultId, mockMember);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('rotateVaultKey', () => {
    const mockVaultId = 'vault4';

    it('should rotate vault key', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/key`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.rotateVaultKey(mockVaultId);

        expect(result).toBe(true);
    });

    it('should throw exception on rotateVaultKey server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/key`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.rotateVaultKey(mockVaultId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});


describe('listVaultMembers', () => {
    const mockVaultId = 'vault8';
    const mockMembers = { member1: 'member1', member2: 'member2' };

    it('should list vault members', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/members`)
            .reply(200, { members: mockMembers });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const members = await keymaster.listVaultMembers(mockVaultId);

        expect(members).toStrictEqual(mockMembers);
    });

    it('should throw exception on listVaultMember server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/members`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listVaultMembers(mockVaultId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addVaultItem', () => {
    const mockVaultId = 'vault4';
    const mockName = 'mockName';
    const mockBuffer = Buffer.from('mockBuffer');

    it('should add vault item', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/items`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.addVaultItem(mockVaultId, mockName, mockBuffer);

        expect(result).toBe(true);
    });

    it('should throw exception on addVaultItem server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.vaults}/${mockVaultId}/items`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addVaultItem(mockVaultId, mockName, mockBuffer);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeVaultItem', () => {
    const mockVaultId = 'vault5';
    const mockName = 'mockName';

    it('should remove vault item', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.removeVaultItem(mockVaultId, mockName);

        expect(result).toBe(true);
    });

    it('should throw exception on removeVaultItem server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeVaultItem(mockVaultId, mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listVaultItems', () => {
    const mockVaultId = 'vault6';
    const mockItems = { item1: 'item1', item2: 'item2' };

    it('should list vault items', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items`)
            .reply(200, { items: mockItems });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const items = await keymaster.listVaultItems(mockVaultId);

        expect(items).toStrictEqual(mockItems);
    });

    it('should list vault items with options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items?confirm=true`)
            .reply(200, { items: mockItems });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const items = await keymaster.listVaultItems(mockVaultId, { confirm: true });

        expect(items).toStrictEqual(mockItems);
    });

    it('should throw exception on listVaultItems server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listVaultItems(mockVaultId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getVaultItem', () => {
    const mockVaultId = 'vault7';
    const mockName = 'mockName';
    const mockData = Buffer.from('mockData');

    it('should return vault item data', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(200, mockData);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getVaultItem(mockVaultId, mockName);

        expect(data).toStrictEqual(mockData);
    });

    it('should return null when missing data', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(200);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getVaultItem(mockVaultId, mockName);

        expect(data).toStrictEqual(null);
    });

    it('should return null on 404 not found', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(404);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getVaultItem(mockVaultId, mockName);

        expect(data).toStrictEqual(null);
    });

    it('should get vault item with options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}?confirm=true`)
            .reply(200, mockData);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getVaultItem(mockVaultId, mockName, { confirm: true });

        expect(data).toStrictEqual(mockData);
    });

    it('should throw exception on getVaultItem server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.vaults}/${mockVaultId}/items/${mockName}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getVaultItem(mockVaultId, mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

const mockDmailId = 'did:cid:dmail';
const mockDmail = { to: ['mockTo'], cc: ['mockCC'], subject: 'Test subject', body: 'Test body' };

describe('createDmail', () => {
    it('should return dmail DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}`)
            .reply(200, { did: mockDmailId });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createDmail(mockDmail);

        expect(did).toStrictEqual(mockDmailId);
    });

    it('should throw exception on createDmail server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createDmail(mockDmail);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateDmail', () => {
    it('should update dmail DID', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateDmail(mockDmailId, mockDmail);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateDmail server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateDmail(mockDmailId, mockDmail);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('sendDmail', () => {
    const mockNotice = 'mockNotice';

    it('should send dmail DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/send`)
            .reply(200, { did: mockNotice });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.sendDmail(mockDmailId);

        expect(did).toBe(mockNotice);
    });

    it('should throw exception on sendDmail server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/send`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.sendDmail(mockDmailId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('fileDmail', () => {
    it('should file dmail DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/file`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.fileDmail(mockDmailId, ['sent']);

        expect(ok).toBe(true);
    });

    it('should throw exception on fileDmail server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/file`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.fileDmail(mockDmailId, ['sent']);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeDmail', () => {
    it('should remove dmail DID', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeDmail(mockDmailId);

        expect(ok).toBe(true);
    });

    it('should throw exception on removeDmail server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeDmail(mockDmailId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addDmailAttachment', () => {
    const mockDmailId = 'dmail1';
    const mockName = 'mockName';
    const mockBuffer = Buffer.from('mockBuffer');

    it('should add dmail attachment', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/attachments`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.addDmailAttachment(mockDmailId, mockName, mockBuffer);

        expect(result).toBe(true);
    });

    it('should throw exception on addDmailAttachment server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/${mockDmailId}/attachments`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addDmailAttachment(mockDmailId, mockName, mockBuffer);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeDmailAttachment', () => {
    const mockDmailId = 'dmail2';
    const mockName = 'mockName';

    it('should remove dmail attachment', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.dmail}/${mockDmailId}/attachments/${mockName}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.removeDmailAttachment(mockDmailId, mockName);

        expect(result).toBe(true);
    });

    it('should throw exception on removeDmailAttachment server error', async () => {
        nock(KeymasterURL)
            .delete(`${Endpoints.dmail}/${mockDmailId}/attachments/${mockName}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeDmailAttachment(mockDmailId, mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listDmailAttachments', () => {
    const mockDmailId = 'dmail3';
    const mockAttachments = { item1: 'item1', item2: 'item2' };

    it('should list vault items', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}/attachments`)
            .reply(200, { attachments: mockAttachments });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const items = await keymaster.listDmailAttachments(mockDmailId);

        expect(items).toStrictEqual(mockAttachments);
    });

    it('should list attachments with options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}/attachments?confirm=true`)
            .reply(200, { attachments: mockAttachments });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const items = await keymaster.listDmailAttachments(mockDmailId, { confirm: true });

        expect(items).toStrictEqual(mockAttachments);
    });

    it('should throw exception on listDmailAttachments server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}/attachments`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listDmailAttachments(mockDmailId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getDmailAttachment', () => {
    const mockVaultId = 'vault7';
    const mockName = 'mockName';
    const mockData = Buffer.from('mockData');

    it('should return attachment data', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockVaultId}/attachments/${mockName}`)
            .reply(200, mockData);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getDmailAttachment(mockVaultId, mockName);

        expect(data).toStrictEqual(mockData);
    });

    it('should return null when missing data', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockVaultId}/attachments/${mockName}`)
            .reply(200);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getDmailAttachment(mockVaultId, mockName);

        expect(data).toStrictEqual(null);
    });

    it('should return null on 404 not found', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockVaultId}/attachments/${mockName}`)
            .reply(404);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const data = await keymaster.getDmailAttachment(mockVaultId, mockName);

        expect(data).toStrictEqual(null);
    });

    it('should throw exception on getDmailAttachment server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockVaultId}/attachments/${mockName}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getDmailAttachment(mockVaultId, mockName);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('importDmail', () => {
    it('should import dmail DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/import`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.importDmail(mockDmailId);

        expect(ok).toBe(true);
    });

    it('should throw exception on importDmail server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.dmail}/import`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.importDmail(mockDmailId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getDmailMessage', () => {
    it('should get message', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(200, { message: mockDmail });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const message = await keymaster.getDmailMessage(mockDmailId);

        expect(message).toStrictEqual(mockDmail);
    });

    it('should get message with options', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}?confirm=true`)
            .reply(200, { message: mockDmail });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const message = await keymaster.getDmailMessage(mockDmailId, { confirm: true });

        expect(message).toStrictEqual(mockDmail);
    });

    it('should throw exception on getDmailMessage server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}/${mockDmailId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getDmailMessage(mockDmailId);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('listDmail', () => {
    const mockDmailList = { dmail1: 'mock1', dmail2: 'mock2' };

    it('should get message', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}`)
            .reply(200, { dmail: mockDmailList });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const dmail = await keymaster.listDmail();

        expect(dmail).toStrictEqual(mockDmailList);
    });

    it('should throw exception on getDmailMessage server error', async () => {
        nock(KeymasterURL)
            .get(`${Endpoints.dmail}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.listDmail();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

const mockNoticeId = 'did:cid:notice';
const mockNotice = { to: ['mockTo'], dids: ['mockDID'] };

describe('createNotice', () => {
    it('should return dmail DID', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.notices}`)
            .reply(200, { did: mockNoticeId });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const did = await keymaster.createNotice(mockNotice);

        expect(did).toStrictEqual(mockNoticeId);
    });

    it('should throw exception on createNotice server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.notices}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createNotice(mockNotice);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('updateNotice', () => {
    it('should update notice DID', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.notices}/${mockNoticeId}`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.updateNotice(mockNoticeId, mockNotice);

        expect(ok).toBe(true);
    });

    it('should throw exception on updateNotice server error', async () => {
        nock(KeymasterURL)
            .put(`${Endpoints.notices}/${mockNoticeId}`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.updateNotice(mockNoticeId, mockNotice);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('refreshNotices', () => {
    it('should refresh notices', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.notices}/refresh`)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.refreshNotices();

        expect(ok).toBe(true);
    });

    it('should throw exception on refreshNotices server error', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.notices}/refresh`)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.refreshNotices();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('exportEncryptedWallet', () => {
    const mockEncWallet: WalletEncFile = {
        version: 1,
        seed: {
            mnemonicEnc: {
                salt: 'salt==',
                iv: 'iviviviv',
                data: 'ciphertext'
            }
        },
        enc: 'top-level-seal'
    };

    it('should export encrypted wallet', async () => {
        nock(KeymasterURL)
            .get(Endpoints.export_wallet_encrypted)
            .reply(200, { wallet: mockEncWallet });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const wallet = await keymaster.exportEncryptedWallet();

        expect(wallet).toStrictEqual(mockEncWallet);
    });

    it('should throw exception on exportEncryptedWallet server error', async () => {
        nock(KeymasterURL)
            .get(Endpoints.export_wallet_encrypted)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.exportEncryptedWallet();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('addLightning', () => {
    const mockConfig = { walletId: 'w1', adminKey: 'admin1', invoiceKey: 'invoice1' };

    it('should add Lightning wallet', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning)
            .reply(200, mockConfig);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const config = await keymaster.addLightning();

        expect(config).toStrictEqual(mockConfig);
    });

    it('should throw exception on addLightning server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.addLightning();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('removeLightning', () => {
    it('should remove Lightning wallet', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.lightning)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.removeLightning();

        expect(ok).toBe(true);
    });

    it('should send the identity and force', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.lightning, { id: 'Alice', force: true })
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await keymaster.removeLightning('Alice', true)).toBe(true);
    });

    it('should throw exception on removeLightning server error', async () => {
        nock(KeymasterURL)
            .delete(Endpoints.lightning)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.removeLightning();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getLightningBalance', () => {
    it('should return balance', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_balance)
            .reply(200, { balance: 1000 });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.getLightningBalance();

        expect(result.balance).toBe(1000);
    });

    it('should throw exception on getLightningBalance server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_balance)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getLightningBalance();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('createLightningInvoice', () => {
    const mockInvoice = { paymentRequest: 'lnbc100...', paymentHash: 'hash123' };

    it('should create an invoice', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_invoice)
            .reply(200, mockInvoice);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const invoice = await keymaster.createLightningInvoice(100, 'test payment');

        expect(invoice).toStrictEqual(mockInvoice);
    });

    it('should throw exception on createLightningInvoice server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_invoice)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.createLightningInvoice(100, 'test');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('payLightningInvoice', () => {
    it('should pay an invoice', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_pay)
            .reply(200, { paymentHash: 'out-hash' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const payment = await keymaster.payLightningInvoice('lnbc100...');

        expect(payment.paymentHash).toBe('out-hash');
    });

    it('should throw exception on payLightningInvoice server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_pay)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.payLightningInvoice('lnbc100...');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('checkLightningPayment', () => {
    const mockStatus = { paid: true, preimage: 'preimage123', paymentHash: 'hash123' };

    it('should check payment status', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_payment)
            .reply(200, mockStatus);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const status = await keymaster.checkLightningPayment('hash123');

        expect(status).toStrictEqual(mockStatus);
    });

    it('should throw exception on checkLightningPayment server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_payment)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.checkLightningPayment('hash123');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('decodeLightningInvoice', () => {
    const mockDecoded = {
        amount: '250000 sats',
        description: '1 cup coffee',
        payment_hash: '0001020304050607080900010203040506070809000102030405060708090102',
        network: 'bc',
    };

    it('should decode an invoice', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_decode)
            .reply(200, mockDecoded);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const info = await keymaster.decodeLightningInvoice('lnbc2500u1...');

        expect(info).toStrictEqual(mockDecoded);
    });

    it('should throw exception on decodeLightningInvoice server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_decode)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.decodeLightningInvoice('lnbc2500u1...');
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('publishLightning', () => {
    it('should publish Lightning', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_publish)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.publishLightning();

        expect(ok).toBe(true);
    });

    it('should throw exception on publishLightning server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_publish)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.publishLightning();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('unpublishLightning', () => {
    it('should unpublish Lightning', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_unpublish)
            .reply(200, { ok: true });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const ok = await keymaster.unpublishLightning();

        expect(ok).toBe(true);
    });

    it('should throw exception on unpublishLightning server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_unpublish)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.unpublishLightning();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('zapLightning', () => {
    const mockPayment = { paymentHash: 'zap-hash-123' };

    it('should zap a DID', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_zap)
            .reply(200, mockPayment);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.zapLightning('did:cid:test', 100);

        expect(result).toStrictEqual(mockPayment);
    });

    it('should throw exception on zapLightning server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_zap)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.zapLightning('did:cid:test', 100);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('getLightningPayments', () => {
    const mockPayments = [
        { paymentHash: 'hash1', amount: 100, fee: 0, memo: 'test', time: '2023-11-14T22:13:20+00:00', pending: false },
        { paymentHash: 'hash2', amount: -50, fee: 1, memo: 'sent', time: '2023-11-14T22:14:40+00:00', pending: false },
    ];

    it('should return payments', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_payments)
            .reply(200, { payments: mockPayments });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const result = await keymaster.getLightningPayments();

        expect(result).toStrictEqual(mockPayments);
    });

    it('should throw exception on getLightningPayments server error', async () => {
        nock(KeymasterURL)
            .post(Endpoints.lightning_payments)
            .reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        try {
            await keymaster.getLightningPayments();
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(ServerError.message);
        }
    });
});

describe('DID document repair', () => {
    it('uses distinct inspection and mutation endpoints and preserves reports', async () => {
        const id = 'Alice / backup';
        const report = { did: 'did:cid:alice', issues: [], changes: null, canRepair: false, confirmed: true };
        const scope = nock(KeymasterURL)
            .get(`/api/v1/did/${encodeURIComponent(id)}/check`).reply(200, { report })
            .post(`/api/v1/did/${encodeURIComponent(id)}/repair`).reply(200, { report: { ...report, submitted: false } });
        const client = await KeymasterClient.create({ url: KeymasterURL });
        expect(await client.checkDID(id)).toEqual(report);
        expect(await client.repairDID(id)).toEqual({ ...report, submitted: false });
        expect(scope.isDone()).toBe(true);
    });
});

describe('error status', () => {
    it('rethrows an answered request as its body, carrying the HTTP status out of sight', async () => {
        nock(KeymasterURL)
            .post(`${Endpoints.cashu}/receive`)
            .reply(400, { error: 'Cashu token already spent' });

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });
        const error: any = await keymaster.receiveCashu('cashuB').catch(e => e);

        expect(error).toStrictEqual({ error: 'Cashu token already spent' });
        expect(error.status).toBe(400);
        expect(Object.keys(error)).toEqual(['error']);
    });
});

describe('Cashu', () => {
    const mint = 'https://mint.example';
    const cases: [string, 'post' | 'delete', string, (keymaster: KeymasterClient) => Promise<unknown>, object, object, unknown][] = [
        ['addCashu', 'post', '', k => k.addCashu('Alice'), { id: 'Alice' }, { url: mint }, { url: mint }],
        ['removeCashu', 'delete', '', k => k.removeCashu(true, 'Alice'), { force: true, id: 'Alice' }, { ok: true }, true],
        ['addCashuMint', 'post', '/mints', k => k.addCashuMint(mint, 'Alice'), { url: mint, id: 'Alice' }, { url: mint }, { url: mint }],
        ['removeCashuMint', 'delete', '/mints', k => k.removeCashuMint(mint, true, 'Alice'), { url: mint, force: true, id: 'Alice' }, { ok: true }, true],
        ['listCashuMints', 'post', '/mints/list', k => k.listCashuMints('Alice'), { id: 'Alice' }, { mints: [{ url: mint }] }, [{ url: mint }]],
        ['getCashuBalance', 'post', '/balance', k => k.getCashuBalance(mint, 'Alice'), { mint, id: 'Alice' }, { spendable: 1 }, { spendable: 1 }],
        ['createCashuMintQuote', 'post', '/quote', k => k.createCashuMintQuote(21, mint, 'Alice'), { amount: 21, mint, id: 'Alice' }, { quote: 'q' }, { quote: 'q' }],
        ['claimCashuMintQuote', 'post', '/claim', k => k.claimCashuMintQuote('q', mint, 'Alice'), { quote: 'q', mint, id: 'Alice' }, { amount: 21 }, { amount: 21 }],
        ['listCashuQuotes', 'post', '/quotes', k => k.listCashuQuotes(mint, 'Alice'), { mint, id: 'Alice' }, { quotes: [{ quote: 'q' }] }, [{ quote: 'q' }]],
        ['meltCashu', 'post', '/melt', k => k.meltCashu('lnbc', mint, 'Alice'), { bolt11: 'lnbc', mint, id: 'Alice' }, { paid: true }, { paid: true }],
        ['sendCashu', 'post', '/send', k => k.sendCashu(21, mint, 'Alice'), { amount: 21, mint, id: 'Alice' }, { token: 'cashuB' }, { token: 'cashuB' }],
        ['receiveCashu', 'post', '/receive', k => k.receiveCashu('cashuB', 'Alice'), { token: 'cashuB', id: 'Alice' }, { amount: 21 }, { amount: 21 }],
        ['checkCashu', 'post', '/check', k => k.checkCashu(mint, 'Alice'), { mint, id: 'Alice' }, { settled: 1 }, { settled: 1 }],
        ['restoreCashu', 'post', '/restore', k => k.restoreCashu(mint, 'Alice'), { mint, id: 'Alice' }, { restored: 1 }, { restored: 1 }],
        ['listCashuSends', 'post', '/sends', k => k.listCashuSends(mint, 'Alice'), { mint, id: 'Alice' }, { sends: [{ amount: 21 }] }, [{ amount: 21 }]],
        ['reclaimCashu', 'post', '/reclaim', k => k.reclaimCashu('op', 'Alice'), { operationId: 'op', id: 'Alice' }, { amount: 21 }, { amount: 21 }],
        ['sendCashuTo', 'post', '/send-to', k => k.sendCashuTo('Bob', 21, { memo: 'm', locktime: 60, mint, name: 'Alice' }), { recipient: 'Bob', amount: 21, memo: 'm', locktime: 60, mint, id: 'Alice' }, { delivered: true }, { delivered: true }],
        ['decodeCashuRequest', 'post', '/decode-request', k => k.decodeCashuRequest('creqA', 'Alice'), { request: 'creqA', id: 'Alice' }, { amount: 10, mints: [mint], mint }, { amount: 10, mints: [mint], mint }],
        ['payCashuRequest', 'post', '/pay-request', k => k.payCashuRequest('creqA', { max: 9, name: 'Alice' }), { request: 'creqA', max: 9, id: 'Alice' }, { token: 'cashuB', mint }, { token: 'cashuB', mint }],
        ['listCashuMessages', 'post', '/messages', k => k.listCashuMessages('Alice'), { id: 'Alice' }, { messages: [{ id: '1' }] }, [{ id: '1' }]],
        ['receiveCashuMessages', 'post', '/accept', k => k.receiveCashuMessages('Alice'), { id: 'Alice' }, { redeemed: [], failed: [] }, { redeemed: [], failed: [] }],
    ];

    it.each(cases)('%s sends its arguments and unwraps the reply', async (_name, verb, path, call, body, reply, expected) => {
        nock(KeymasterURL)[verb](`${Endpoints.cashu}${path}`, body as nock.RequestBodyMatcher).reply(200, reply);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        expect(await call(keymaster)).toStrictEqual(expected);
    });

    it.each(cases)('%s throws the server error', async (_name, verb, path, call) => {
        nock(KeymasterURL)[verb](`${Endpoints.cashu}${path}`).reply(500, ServerError);

        const keymaster = await KeymasterClient.create({ url: KeymasterURL });

        await expect(call(keymaster)).rejects.toMatchObject({ message: ServerError.message });
    });
});

it('passes the NIP-44 identity when supplied and preserves server errors', async () => {
    const keymaster = await KeymasterClient.create({ url: KeymasterURL });
    nock(KeymasterURL).post('/api/v1/nostr/nip44/encrypt', { peer: 'b', plaintext: 'fixture', id: 'alice' })
        .reply(200, { result: 'encrypted' });
    expect(await keymaster.nip44Encrypt('b', 'fixture', 'alice')).toBe('encrypted');
    nock(KeymasterURL).post('/api/v1/nostr/nip44/decrypt', { peer: 'b', ciphertext: 'encrypted' })
        .reply(404, { error: 'Wallet not found' });
    await expect(keymaster.nip44Decrypt('b', 'encrypted')).rejects.toMatchObject({ error: 'Wallet not found', status: 404 });
});
