import { jest } from '@jest/globals';
import { WalletNotFoundError } from '@didcid/common/errors';
import { ARCHON_MCP_TOOL_DEFINITIONS, registerArchonTools, McpServerConfig } from '@didcid/mcp-server';

type ToolHandler = (args?: unknown) => Promise<any>;

class FakeServer {
    tools = new Map<string, { config: any; handler: ToolHandler }>();

    registerTool(name: string, config: any, handler: ToolHandler) {
        this.tools.set(name, { config, handler });
    }
}

const baseConfig: McpServerConfig = {
    nodeUrl: 'http://localhost:4224',
    walletType: 'json',
    walletPath: './wallet.json',
    passphrase: 'secret',
    defaultRegistry: undefined,
    readOnly: false,
    inlineLimit: 16 * 1024,
};

const mutatingTools = ARCHON_MCP_TOOL_DEFINITIONS.filter(definition => definition.mutates).map(definition => definition.name);
const revealingTools = ARCHON_MCP_TOOL_DEFINITIONS.filter(definition => definition.reveals).map(definition => definition.name);
const withheldTools = ARCHON_MCP_TOOL_DEFINITIONS.filter(definition => definition.revealsKeys || definition.signsAsUser).map(definition => definition.name);
const readTools = ARCHON_MCP_TOOL_DEFINITIONS.filter(definition => !definition.mutates && !definition.revealsKeys && !definition.signsAsUser).map(definition => definition.name);
const inlineFile = {
    name: 'hello.txt',
    mimeType: 'text/plain',
    data: Buffer.from('hello').toString('base64'),
};

const defaultToolArgs = {
    address: 'alice@example.com',
    alias: 'alice-alias',
    amount: 21,
    anoncrypt: true,
    attachment: inlineFile,
    ballot: 'did:cid:ballot',
    bolt11: 'lnbc...',
    challenge: { prompt: 'prove it' },
    claims: { name: 'Alice' },
    config: { version: 2, name: 'Poll', description: 'Best option?', options: ['yes', 'no'], deadline: '2099-01-01T00:00:00Z' },
    confirm: true,
    confirmPayment: true,
    controller: 'did:cid:bob',
    credential: {
        '@context': ['https://www.w3.org/ns/credentials/v2'],
        type: ['VerifiableCredential'],
        issuer: 'did:cid:issuer',
        validFrom: '2026-01-01T00:00:00Z',
        credentialSubject: { id: 'did:cid:alice', name: 'Alice' },
    },
    data: { hello: 'world' },
    did: 'did:cid:alice',
    domain: 'example.com',
    encryption: 'XC20P',
    endpoint: 'https://example.com/didcomm',
    file: inlineFile,
    group: 'did:cid:group',
    groupName: 'Friends',
    id: 'did:cid:asset',
    includeIds: true,
    issuer: 'did:cid:issuer',
    item: inlineFile,
    key: 'hello',
    member: 'did:cid:member',
    memo: 'coffee',
    message: { to: ['did:cid:bob'], cc: [], subject: 'hi', body: 'hello' },
    name: 'Alice',
    newName: 'Alicia',
    newPassphrase: 'new secret',
    nsec: 'nsec1example',
    object: { hello: 'world' },
    oldName: 'Alice',
    operationId: 'op',
    request: 'creqA...',
    owner: 'did:cid:alice',
    packed: 'packed-message',
    paymentHash: 'hash',
    poll: 'did:cid:poll',
    quoteId: 'quote-1',
    recoveryPhrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    registry: 'hyperswarm',
    recipient: 'did:cid:bob',
    response: 'did:cid:response',
    reveal: true,
    routingKeys: ['did:cid:mediator#key-agreement-1'],
    schema: { type: 'object' },
    sign: true,
    subject: 'did:cid:subject',
    tags: ['inbox'],
    to: 'did:cid:bob',
    token: 'cashuB',
    url: 'https://mint.example',
    validFrom: '2026-01-01T00:00:00.000Z',
    validUntil: '2026-12-31T00:00:00.000Z',
    value: 'world',
    version: 1,
    vote: 1,
    wallet: { version: 2, seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' } }, counter: 0, ids: {} },
};

const toolArgOverrides: Record<string, Record<string, unknown>> = {
    archon_ack_didcomm: { ids: ['mailbox-id-1'] },
    archon_bind_credential: { schema: 'did:cid:schema' },
    archon_create_response: { challenge: 'did:cid:challenge' },
    archon_create_schema_template: { schema: 'did:cid:schema' },
    archon_encrypt_message: { message: 'hello' },
    archon_remove_vault_item: { item: 'hello.txt' },
    archon_get_vault_item: { item: 'hello.txt' },
    archon_memeplex_publish: { object: { kind: 'post', text: 'hello' }, registry: 'BTC:mainnet' },
    archon_memeplex_edit: { object: { kind: 'post', text: 'hello' } },
};

// Asserts a spec-shaped success: no isError, and structuredContent (when the result is a
// JSON object) mirrors the serialized text block. Returns the payload. Tools that emit
// image/resource blocks carry their metadata in a trailing text block, so this looks the
// text block up by type rather than assuming it comes first.
function expectOk(response: any) {
    if (response.isError) {
        throw new Error(`unexpected tool error: ${response.content[0].text}`);
    }

    const textBlock = response.content.find((block: any) => block.type === 'text');
    expect(textBlock).toBeDefined();

    const text = textBlock.text;
    const payload = text === '' ? undefined : JSON.parse(text);

    if (isJsonObject(payload)) {
        expect(response.structuredContent).toStrictEqual(payload);
    } else {
        expect(response.structuredContent).toBeUndefined();
    }

    return payload;
}

// Asserts a spec-shaped tool execution error. Returns the message.
function expectFail(response: any): string {
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toBeUndefined();

    return response.content[0].text;
}

function isJsonObject(value: unknown) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function argsForTool(name: string) {
    return {
        ...defaultToolArgs,
        ...(toolArgOverrides[name] || {}),
    };
}

function mockRuntime(overrides: Record<string, unknown> = {}) {
    const defaults: Record<string, any> = {
        loadWallet: jest.fn<any>().mockResolvedValue({ version: 2, ids: {} }),
        loadOrCreateWallet: jest.fn<any>().mockResolvedValue({ version: 2, ids: {} }),
        newWallet: jest.fn<any>().mockResolvedValue({ version: 2, ids: {} }),
        changePassphrase: jest.fn<any>().mockResolvedValue(true),
        checkWallet: jest.fn<any>().mockResolvedValue({ checked: 0, unresolved: 0, deleted: 0 }),
        fixWallet: jest.fn<any>().mockResolvedValue({ idsRemoved: 0, ownedRemoved: 0, heldRemoved: 0, aliasesRemoved: 0, idsUnresolved: 0, ownedUnresolved: 0, heldUnresolved: 0, aliasesUnresolved: 0 }),
        exportEncryptedWallet: jest.fn<any>().mockResolvedValue({ version: 2, mnemonicEnc: 'encrypted' }),
        saveWallet: jest.fn<any>().mockResolvedValue(true),
        decryptMnemonic: jest.fn<any>().mockResolvedValue('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'),
        backupWallet: jest.fn<any>().mockResolvedValue('did:cid:wallet'),
        recoverWallet: jest.fn<any>().mockResolvedValue({ version: 2, ids: {} }),
        listIds: jest.fn<any>().mockResolvedValue(['alice']),
        getCurrentId: jest.fn<any>().mockResolvedValue('alice'),
        setCurrentId: jest.fn<any>().mockResolvedValue(true),
        createId: jest.fn<any>().mockResolvedValue('did:cid:new'),
        backupId: jest.fn<any>().mockResolvedValue(true),
        recoverId: jest.fn<any>().mockResolvedValue('alice'),
        removeId: jest.fn<any>().mockResolvedValue(true),
        renameId: jest.fn<any>().mockResolvedValue(true),
        rotateKeys: jest.fn<any>().mockResolvedValue(true),
        checkDID: jest.fn<any>().mockResolvedValue({ did: 'did:cid:alice', issues: [], changes: null, canRepair: false, confirmed: true }),
        repairDID: jest.fn<any>().mockResolvedValue({ did: 'did:cid:alice', issues: [], changes: null, canRepair: false, confirmed: true, submitted: false }),
        revokeDID: jest.fn<any>().mockResolvedValue(true),
        changeRegistry: jest.fn<any>().mockResolvedValue(true),
        encryptMessage: jest.fn<any>().mockResolvedValue('did:cid:encrypted'),
        decryptMessage: jest.fn<any>().mockResolvedValue('plaintext'),
        decryptJSON: jest.fn<any>().mockResolvedValue({ hello: 'world' }),
        addProof: jest.fn<any>().mockResolvedValue({ proof: {} }),
        verifyProof: jest.fn<any>().mockResolvedValue(true),
        createChallenge: jest.fn<any>().mockResolvedValue('did:cid:challenge'),
        createResponse: jest.fn<any>().mockResolvedValue('did:cid:response'),
        verifyResponse: jest.fn<any>().mockResolvedValue({ match: true }),
        bindCredential: jest.fn<any>().mockResolvedValue({ type: ['VerifiableCredential'] }),
        issueCredential: jest.fn<any>().mockResolvedValue('did:cid:credential'),
        listIssued: jest.fn<any>().mockResolvedValue(['did:cid:credential']),
        updateCredential: jest.fn<any>().mockResolvedValue(true),
        revokeCredential: jest.fn<any>().mockResolvedValue(true),
        acceptCredential: jest.fn<any>().mockResolvedValue(true),
        listCredentials: jest.fn<any>().mockResolvedValue(['did:cid:credential']),
        getCredential: jest.fn<any>().mockResolvedValue({ type: ['VerifiableCredential'] }),
        publishCredential: jest.fn<any>().mockResolvedValue({ type: ['VerifiableCredential'] }),
        unpublishCredential: jest.fn<any>().mockResolvedValue('OK'),
        resolveDID: jest.fn<any>().mockResolvedValue({ didDocument: { id: 'did:cid:alice' } }),
        listAliases: jest.fn<any>().mockResolvedValue({ me: 'did:cid:alice' }),
        addAlias: jest.fn<any>().mockResolvedValue(true),
        getAlias: jest.fn<any>().mockResolvedValue('did:cid:alice'),
        removeAlias: jest.fn<any>().mockResolvedValue(true),
        listAddresses: jest.fn<any>().mockResolvedValue({}),
        getAddress: jest.fn<any>().mockResolvedValue({ address: 'alice@example.com' }),
        importAddress: jest.fn<any>().mockResolvedValue({}),
        checkAddress: jest.fn<any>().mockResolvedValue({ available: true }),
        addAddress: jest.fn<any>().mockResolvedValue(true),
        removeAddress: jest.fn<any>().mockResolvedValue(true),
        publishAddress: jest.fn<any>().mockResolvedValue(true),
        unpublishAddress: jest.fn<any>().mockResolvedValue(true),
        addNostr: jest.fn<any>().mockResolvedValue({ npub: 'npub...' }),
        importNostr: jest.fn<any>().mockResolvedValue({ npub: 'npub...' }),
        removeNostr: jest.fn<any>().mockResolvedValue(true),
        addLightning: jest.fn<any>().mockResolvedValue({ walletId: 'wallet' }),
        removeLightning: jest.fn<any>().mockResolvedValue(true),
        getLightningBalance: jest.fn<any>().mockResolvedValue({ balance: 0 }),
        decodeLightningInvoice: jest.fn<any>().mockResolvedValue({ amount: '1 sats' }),
        createLightningInvoice: jest.fn<any>().mockResolvedValue({ bolt11: 'lnbc...' }),
        payLightningInvoice: jest.fn<any>().mockResolvedValue({ paymentHash: 'hash' }),
        checkLightningPayment: jest.fn<any>().mockResolvedValue({ paid: true }),
        publishLightning: jest.fn<any>().mockResolvedValue(true),
        unpublishLightning: jest.fn<any>().mockResolvedValue(true),
        zapLightning: jest.fn<any>().mockResolvedValue({ paymentHash: 'hash' }),
        getLightningPayments: jest.fn<any>().mockResolvedValue([]),
        addCashu: jest.fn<any>().mockResolvedValue({ url: 'https://mint.example' }),
        removeCashu: jest.fn<any>().mockResolvedValue(true),
        addCashuMint: jest.fn<any>().mockResolvedValue({ url: 'https://mint.example' }),
        removeCashuMint: jest.fn<any>().mockResolvedValue(true),
        listCashuMints: jest.fn<any>().mockResolvedValue([]),
        getCashuBalance: jest.fn<any>().mockResolvedValue({ spendable: 0, inFlight: 0, outstanding: 0 }),
        createCashuMintQuote: jest.fn<any>().mockResolvedValue({ quote: 'quote-1', request: 'lnbc...', amount: 21, state: 'UNPAID' }),
        claimCashuMintQuote: jest.fn<any>().mockResolvedValue({ amount: 21, mint: 'https://mint.example' }),
        listCashuQuotes: jest.fn<any>().mockResolvedValue([]),
        meltCashu: jest.fn<any>().mockResolvedValue({ paid: true, change: 0 }),
        sendCashu: jest.fn<any>().mockResolvedValue({ token: 'cashuB', amount: 21, fee: 0, operationId: 'op' }),
        receiveCashu: jest.fn<any>().mockResolvedValue({ amount: 21, mint: 'https://mint.example' }),
        checkCashu: jest.fn<any>().mockResolvedValue({ settled: 0, open: 0 }),
        restoreCashu: jest.fn<any>().mockResolvedValue({ restored: 0, amount: 0 }),
        listCashuSends: jest.fn<any>().mockResolvedValue([]),
        reclaimCashu: jest.fn<any>().mockResolvedValue({ amount: 21, mint: 'https://mint.example' }),
        sendCashuTo: jest.fn<any>().mockResolvedValue({ token: 'cashuB', delivered: true }),
        decodeCashuRequest: jest.fn<any>().mockResolvedValue({ amount: 10, mints: ['https://mint.example'], mint: 'https://mint.example' }),
        payCashuRequest: jest.fn<any>().mockResolvedValue({ token: 'cashuB', amount: 10, fee: 0, operationId: 'op', mint: 'https://mint.example' }),
        listCashuMessages: jest.fn<any>().mockResolvedValue([]),
        receiveCashuMessages: jest.fn<any>().mockResolvedValue({ redeemed: [], failed: [] }),
        createGroup: jest.fn<any>().mockResolvedValue('did:cid:group'),
        listGroups: jest.fn<any>().mockResolvedValue(['did:cid:group']),
        getGroup: jest.fn<any>().mockResolvedValue({ members: [] }),
        addGroupMember: jest.fn<any>().mockResolvedValue(true),
        removeGroupMember: jest.fn<any>().mockResolvedValue(true),
        testGroup: jest.fn<any>().mockResolvedValue(true),
        createSchema: jest.fn<any>().mockResolvedValue('did:cid:schema'),
        listSchemas: jest.fn<any>().mockResolvedValue(['did:cid:schema']),
        getSchema: jest.fn<any>().mockResolvedValue({ type: 'object' }),
        createTemplate: jest.fn<any>().mockResolvedValue({ propertyName: 'TBD' }),
        listAssets: jest.fn<any>().mockResolvedValue(['asset']),
        createGrant: jest.fn<any>().mockResolvedValue('did:cid:grant'),
        listGrants: jest.fn<any>().mockResolvedValue([{ did: 'did:cid:grant', status: 'pending' }]),
        updateGrant: jest.fn<any>().mockResolvedValue(true),
        revokeGrant: jest.fn<any>().mockResolvedValue(true),
        publishSite: jest.fn<any>().mockResolvedValue(true),
        unpublishSite: jest.fn<any>().mockResolvedValue(true),
        memeplexRequestGrant: jest.fn<any>().mockResolvedValue({ did: 'did:cid:request', link: 'archon://auth?grant=did:cid:request', request: { v: 1, name: 'Agent', registries: ['BTC:mainnet'] } }),
        memeplexPublish: jest.fn<any>().mockResolvedValue('did:cid:object'),
        memeplexEdit: jest.fn<any>().mockResolvedValue(true),
        memeplexWithdraw: jest.fn<any>().mockResolvedValue(true),
        memeplexHandOver: jest.fn<any>().mockResolvedValue(true),
        memeplexContinue: jest.fn<any>().mockResolvedValue('did:cid:continued'),
        memeplexStatus: jest.fn<any>().mockResolvedValue(null),
        createAsset: jest.fn<any>().mockResolvedValue('did:cid:asset'),
        createImage: jest.fn<any>().mockResolvedValue('did:cid:image'),
        createFile: jest.fn<any>().mockResolvedValue('did:cid:file'),
        resolveAsset: jest.fn<any>().mockResolvedValue({ hello: 'world' }),
        getImage: jest.fn<any>().mockResolvedValue({ file: { filename: 'image.png', type: 'image/png', data: Buffer.from('image') }, image: { width: 1, height: 1 } }),
        getFile: jest.fn<any>().mockResolvedValue({ filename: 'file.txt', type: 'text/plain', data: Buffer.from('file') }),
        lookupDID: jest.fn<any>().mockResolvedValue('did:cid:file'),
        mergeData: jest.fn<any>().mockResolvedValue(true),
        updateImage: jest.fn<any>().mockResolvedValue(true),
        updateFile: jest.fn<any>().mockResolvedValue(true),
        transferAsset: jest.fn<any>().mockResolvedValue(true),
        cloneAsset: jest.fn<any>().mockResolvedValue('did:cid:clone'),
        pollTemplate: jest.fn<any>().mockResolvedValue({ version: 2 }),
        createPoll: jest.fn<any>().mockResolvedValue('did:cid:poll'),
        addPollVoter: jest.fn<any>().mockResolvedValue(true),
        removePollVoter: jest.fn<any>().mockResolvedValue(true),
        listPollVoters: jest.fn<any>().mockResolvedValue({}),
        viewPoll: jest.fn<any>().mockResolvedValue({}),
        votePoll: jest.fn<any>().mockResolvedValue('did:cid:ballot'),
        sendPoll: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        sendBallot: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        viewBallot: jest.fn<any>().mockResolvedValue({}),
        updatePoll: jest.fn<any>().mockResolvedValue(true),
        publishPoll: jest.fn<any>().mockResolvedValue(true),
        unpublishPoll: jest.fn<any>().mockResolvedValue(true),
        createVault: jest.fn<any>().mockResolvedValue('did:cid:vault'),
        listVaultItems: jest.fn<any>().mockResolvedValue({}),
        addVaultMember: jest.fn<any>().mockResolvedValue(true),
        removeVaultMember: jest.fn<any>().mockResolvedValue(true),
        rotateVaultKey: jest.fn<any>().mockResolvedValue(true),
        listVaultMembers: jest.fn<any>().mockResolvedValue({}),
        addVaultItem: jest.fn<any>().mockResolvedValue(true),
        removeVaultItem: jest.fn<any>().mockResolvedValue(true),
        getVaultItem: jest.fn<any>().mockResolvedValue(Buffer.from('vault')),
        createDmail: jest.fn<any>().mockResolvedValue('did:cid:dmail'),
        updateDmail: jest.fn<any>().mockResolvedValue(true),
        sendDmail: jest.fn<any>().mockResolvedValue('did:cid:notice'),
        getDmailMessage: jest.fn<any>().mockResolvedValue({ subject: 'hello' }),
        listDmail: jest.fn<any>().mockResolvedValue({}),
        fileDmail: jest.fn<any>().mockResolvedValue(true),
        refreshNotices: jest.fn<any>().mockResolvedValue(true),
        importDmail: jest.fn<any>().mockResolvedValue(true),
        removeDmail: jest.fn<any>().mockResolvedValue(true),
        addDmailAttachment: jest.fn<any>().mockResolvedValue(true),
        removeDmailAttachment: jest.fn<any>().mockResolvedValue(true),
        getDmailAttachment: jest.fn<any>().mockResolvedValue(Buffer.from('attachment')),
        listDmailAttachments: jest.fn<any>().mockResolvedValue({}),
        publishAssertionKey: jest.fn<any>().mockResolvedValue(true),
        unpublishAssertionKey: jest.fn<any>().mockResolvedValue(true),
        publishDidComm: jest.fn<any>().mockResolvedValue(true),
        unpublishDidComm: jest.fn<any>().mockResolvedValue(true),
        packDidComm: jest.fn<any>().mockResolvedValue('packed'),
        unpackDidComm: jest.fn<any>().mockResolvedValue({ body: 'hello' }),
        sendDidComm: jest.fn<any>().mockResolvedValue(['msg-1']),
        receiveDidComm: jest.fn<any>().mockResolvedValue([{ body: 'hello' }]),
        ackDidComm: jest.fn<any>().mockResolvedValue(1),
        mediateDidComm: jest.fn<any>().mockResolvedValue({ forwarded: 1 }),
        sendCredentialDidComm: jest.fn<any>().mockResolvedValue(['msg-1']),
        acceptCredentialDidComm: jest.fn<any>().mockResolvedValue(true),
        ...overrides,
    };

    return {
        node: {
            getVersion: jest.fn<any>().mockResolvedValue({ version: '0.10.0', commit: 'abc123' }),
            getStatus: jest.fn<any>().mockResolvedValue({ ready: true }),
            listRegistries: jest.fn<any>().mockResolvedValue(['hyperswarm']),
        },
        keymaster: defaults,
    };
}

describe('mcp server tools', () => {
    it('registers the CLI-complete tool surface', () => {
        const server = new FakeServer();
        registerArchonTools(server, mockRuntime() as any, baseConfig);

        expect([...server.tools.keys()].sort()).toStrictEqual(ARCHON_MCP_TOOL_DEFINITIONS.map(definition => definition.name).sort());
    });

    it('calls read tools and returns compact JSON payloads', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_list_registries')!.handler({});

        expect(expectOk(response)).toStrictEqual(['hyperswarm']);
        expect(runtime.node.listRegistries).toHaveBeenCalledTimes(1);
    });

    it('executes every registered tool with representative valid inputs', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        for (const definition of ARCHON_MCP_TOOL_DEFINITIONS) {
            const response = await server.tools.get(definition.name)!.handler(argsForTool(definition.name));
            if (response.isError) {
                throw new Error(`${definition.name}: ${response.content[0].text}`);
            }
            expectOk(response);
        }
    });

    it('carries object results in structuredContent, mirrored by the text block', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_resolve_did')!.handler({ did: 'did:cid:alice' });

        expect(response.isError).toBeUndefined();
        expect(response.structuredContent).toStrictEqual({ didDocument: { id: 'did:cid:alice' } });
        expect(JSON.parse(response.content[0].text)).toStrictEqual(response.structuredContent);
    });

    it('omits structuredContent for non-object results', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // MCP requires structuredContent to be a JSON object, so an array result rides the text block alone.
        const listResponse = await server.tools.get('archon_list_ids')!.handler({});
        expect(listResponse.structuredContent).toBeUndefined();
        expect(JSON.parse(listResponse.content[0].text)).toStrictEqual(['alice']);

        const stringResponse = await server.tools.get('archon_create_id')!.handler({ name: 'Alice' });
        expect(stringResponse.structuredContent).toBeUndefined();
        expect(JSON.parse(stringResponse.content[0].text)).toBe('did:cid:new');
    });

    it('omits structuredContent for objects that serialize to a JSON scalar', async () => {
        const server = new FakeServer();
        // A Date is a JS object but serializes to a JSON string, as is anything with a
        // toJSON() returning a non-object. structuredContent must stay a JSON object.
        const runtime = mockRuntime({
            resolveDID: jest.fn<any>().mockResolvedValue(new Date('2026-01-01T00:00:00.000Z')),
            getCredential: jest.fn<any>().mockResolvedValue({ toJSON: () => 'did:cid:credential' }),
        });
        registerArchonTools(server, runtime as any, baseConfig);

        const dateResponse = await server.tools.get('archon_resolve_did')!.handler({ did: 'did:cid:alice' });
        expect(dateResponse.structuredContent).toBeUndefined();
        expect(JSON.parse(dateResponse.content[0].text)).toBe('2026-01-01T00:00:00.000Z');

        const toJsonResponse = await server.tools.get('archon_get_credential')!.handler({ did: 'did:cid:credential' });
        expect(toJsonResponse.structuredContent).toBeUndefined();
        expect(JSON.parse(toJsonResponse.content[0].text)).toBe('did:cid:credential');
    });

    it('leaves out tools that change something, sign as the user or reveal keys in read-only mode', () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, { ...baseConfig, readOnly: true });

        expect([...server.tools.keys()].sort()).toStrictEqual(readTools.sort());
        for (const tool of [...mutatingTools, ...withheldTools]) {
            expect(server.tools.has(tool)).toBe(false);
        }
        expect(withheldTools.sort()).toStrictEqual([
            'archon_backup_wallet_file',
            'archon_pack_didcomm',
            'archon_show_mnemonic',
            'archon_show_wallet',
            'archon_sign_file',
        ]);
        for (const tool of ['archon_decrypt_did', 'archon_decrypt_json', 'archon_list_dmail', 'archon_get_vault_item']) {
            expect(server.tools.has(tool)).toBe(true);
        }
        expect(runtime.keymaster.createId).not.toHaveBeenCalled();
    });

    it('never returns the admin key of a Lightning wallet', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime({ addLightning: jest.fn<any>().mockResolvedValue({ walletId: 'w1', adminKey: 'admin', invoiceKey: 'invoice' }) });
        registerArchonTools(server, runtime as any, baseConfig);

        const result = expectOk(await server.tools.get('archon_add_lightning')!.handler({}));
        expect(result).toStrictEqual({ walletId: 'w1', invoiceKey: 'invoice' });
    });

    it('marks every tool that takes reveal: true and changes nothing as revealing', () => {
        const takesReveal = ARCHON_MCP_TOOL_DEFINITIONS
            .filter(definition => !definition.mutates && 'reveal' in ((definition.schema as any).shape ?? {}))
            .map(definition => definition.name);
        expect(revealingTools.sort()).toStrictEqual(takesReveal.sort());
        expect(revealingTools.sort()).toStrictEqual([
            'archon_backup_wallet_file',
            'archon_decrypt_did',
            'archon_decrypt_json',
            'archon_show_mnemonic',
            'archon_show_wallet',
        ]);
    });

    it('offers the secret-revealing tools when read-only mode is off', () => {
        const server = new FakeServer();
        registerArchonTools(server, mockRuntime() as any, baseConfig);
        for (const tool of revealingTools) {
            expect(server.tools.has(tool)).toBe(true);
        }
    });

    it('inspects a DID without writing and requires confirmation to repair it', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const report = expectOk(await server.tools.get('archon_check_did')!.handler({ did: 'Alice' }));
        expect(report).toMatchObject({ canRepair: false, confirmed: true });
        expect(runtime.keymaster.checkDID).toHaveBeenCalledWith('Alice');
        expect(runtime.keymaster.repairDID).not.toHaveBeenCalled();

        const rejected = await server.tools.get('archon_repair_did')!.handler({ did: 'Alice' });
        expect(expectFail(rejected)).toContain('Invalid input: expected true');
        expect(runtime.keymaster.repairDID).not.toHaveBeenCalled();

        const repaired = expectOk(await server.tools.get('archon_repair_did')!.handler({ did: 'Alice', confirm: true }));
        expect(repaired).toMatchObject({ submitted: false });
        expect(runtime.keymaster.repairDID).toHaveBeenCalledWith('Alice');
    });

    it('passes force to removeLightning in its argument order', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        expectOk(await server.tools.get('archon_remove_lightning')!.handler({ id: 'Alice', force: true, confirm: true }));
        expect(runtime.keymaster.removeLightning).toHaveBeenLastCalledWith('Alice', true);

        expectOk(await server.tools.get('archon_remove_lightning')!.handler({ id: 'Alice', confirm: true }));
        expect(runtime.keymaster.removeLightning).toHaveBeenLastCalledWith('Alice', undefined);
    });

    it('requires explicit confirmation for destructive tools', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_revoke_did')!.handler({ did: 'did:cid:alice' });

        expect(expectFail(response)).toContain('Invalid input: expected true');
        expect(runtime.keymaster.revokeDID).not.toHaveBeenCalled();
    });

    it('passes a grant request, its options and changes to Keymaster, with null kept', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);
        const request = 'archon://auth?grant=did:cid:request';
        const call = (name: string, args: Record<string, unknown>) => server.tools.get(name)!.handler(args);

        runtime.keymaster.resolveDID.mockResolvedValue({ didDocumentRegistration: { registry: 'BTC:mainnet' } });
        expect(expectOk(await call('archon_create_grant', { request }))).toStrictEqual({ did: 'did:cid:grant', registry: 'BTC:mainnet' });
        expect(runtime.keymaster.createGrant).toHaveBeenLastCalledWith(request, undefined);
        expect(runtime.keymaster.resolveDID).toHaveBeenLastCalledWith('did:cid:grant');

        runtime.keymaster.resolveDID.mockRejectedValueOnce(new Error('unreachable'));
        expect(expectOk(await call('archon_create_grant', { request }))).toStrictEqual({ did: 'did:cid:grant' });

        expectOk(await call('archon_create_grant', { request, registry: 'ETH:mainnet', actions: ['example:tag'], expiresAt: null }));
        expect(runtime.keymaster.createGrant)
            .toHaveBeenLastCalledWith(request, { registry: 'ETH:mainnet', actions: ['example:tag'], expiresAt: null });

        expect(expectOk(await call('archon_list_grants', { owner: 'Alice' }))).toStrictEqual([{ did: 'did:cid:grant', status: 'pending' }]);
        expect(runtime.keymaster.listGrants).toHaveBeenLastCalledWith('Alice');

        expectOk(await call('archon_update_grant', { id: 'did:cid:grant', actions: null, expiresAt: '2028-01-01T00:00:00Z' }));
        expect(runtime.keymaster.updateGrant)
            .toHaveBeenLastCalledWith('did:cid:grant', { actions: null, expiresAt: '2028-01-01T00:00:00Z' });

        expectOk(await call('archon_update_grant', { id: 'did:cid:grant' }));
        expect(runtime.keymaster.updateGrant).toHaveBeenLastCalledWith('did:cid:grant', {});

        expect(expectFail(await call('archon_create_grant', { request, actions: [] }))).toContain('actions');
        expect(expectFail(await call('archon_revoke_grant', { id: 'did:cid:grant' }))).toContain('Invalid input: expected true');
        expect(runtime.keymaster.revokeGrant).not.toHaveBeenCalled();

        expectOk(await call('archon_revoke_grant', { id: 'did:cid:grant', confirm: true }));
        expect(runtime.keymaster.revokeGrant).toHaveBeenCalledWith('did:cid:grant');
    });

    it('passes Memeplex objects and their options to Keymaster, and asks before withdrawing one', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);
        const call = (name: string, args: Record<string, unknown>) => server.tools.get(name)!.handler(args);
        const reply = { kind: 'reply', target: 'did:cid:post', text: 'A reply.', tags: ['note'] };

        expect(expectOk(await call('archon_memeplex_request_grant', { name: 'Agent', actions: ['memeplex:post'] })))
            .toStrictEqual({ did: 'did:cid:request', link: 'archon://auth?grant=did:cid:request', request: { v: 1, name: 'Agent', registries: ['BTC:mainnet'] } });
        expect(runtime.keymaster.memeplexRequestGrant).toHaveBeenLastCalledWith('Agent', { actions: ['memeplex:post'] });

        expect(expectOk(await call('archon_memeplex_publish', { object: reply, grant: 'did:cid:grant' }))).toBe('did:cid:object');
        expect(runtime.keymaster.memeplexPublish).toHaveBeenLastCalledWith(reply, { grant: 'did:cid:grant' });
        expectOk(await call('archon_memeplex_publish', { object: { kind: 'post', title: 'An article' }, registry: 'BTC:mainnet', body: '# Text' }));
        expect(runtime.keymaster.memeplexPublish).toHaveBeenLastCalledWith({ kind: 'post', title: 'An article' }, { registry: 'BTC:mainnet', body: '# Text' });
        expect(expectFail(await call('archon_memeplex_publish', { object: { text: 'No kind.' }, registry: 'BTC:mainnet' }))).toContain('kind');

        expectOk(await call('archon_memeplex_edit', { id: 'did:cid:object', object: reply }));
        expect(runtime.keymaster.memeplexEdit).toHaveBeenLastCalledWith('did:cid:object', reply, undefined);

        expectOk(await call('archon_memeplex_hand_over', { id: 'did:cid:object' }));
        expect(runtime.keymaster.memeplexHandOver).toHaveBeenLastCalledWith('did:cid:object', undefined, undefined);
        expectOk(await call('archon_memeplex_hand_over', { id: 'did:cid:object', grant: 'did:cid:grant' }));
        expect(runtime.keymaster.memeplexHandOver).toHaveBeenLastCalledWith('did:cid:object', 'did:cid:grant', undefined);
        expectOk(await call('archon_memeplex_hand_over', { id: 'did:cid:object', identity: 'second' }));
        expect(runtime.keymaster.memeplexHandOver).toHaveBeenLastCalledWith('did:cid:object', undefined, { identity: 'second' });

        expect(expectOk(await call('archon_memeplex_continue', { id: 'did:cid:object' }))).toBe('did:cid:continued');
        expect(runtime.keymaster.memeplexContinue).toHaveBeenLastCalledWith('did:cid:object', undefined);
        expectOk(await call('archon_memeplex_continue', { id: 'did:cid:object', grant: 'did:cid:grant', versionId: 'bagaaieraversion', changes: { text: 'Continued.', title: null }, body: '# Text' }));
        expect(runtime.keymaster.memeplexContinue).toHaveBeenLastCalledWith('did:cid:object', { grant: 'did:cid:grant', versionId: 'bagaaieraversion', changes: { text: 'Continued.', title: null }, body: '# Text' });

        expect(expectOk(await call('archon_memeplex_status', { id: 'did:cid:object' }))).toBeNull();
        expect(runtime.keymaster.memeplexStatus).toHaveBeenLastCalledWith('did:cid:object');

        expect(expectFail(await call('archon_memeplex_withdraw', { id: 'did:cid:object' }))).toContain('Invalid input: expected true');
        expect(runtime.keymaster.memeplexWithdraw).not.toHaveBeenCalled();
        expectOk(await call('archon_memeplex_withdraw', { id: 'did:cid:object', confirm: true }));
        expect(runtime.keymaster.memeplexWithdraw).toHaveBeenLastCalledWith('did:cid:object', undefined);
        expectOk(await call('archon_memeplex_withdraw', { id: 'did:cid:object', confirm: true, identity: 'second' }));
        expect(runtime.keymaster.memeplexWithdraw).toHaveBeenLastCalledWith('did:cid:object', { identity: 'second' });

        const writes = ARCHON_MCP_TOOL_DEFINITIONS.filter(definition => definition.name.startsWith('archon_memeplex_') && definition.mutates).map(definition => definition.name);
        expect(writes.sort()).toStrictEqual(['archon_memeplex_continue', 'archon_memeplex_edit', 'archon_memeplex_hand_over', 'archon_memeplex_publish', 'archon_memeplex_request_grant', 'archon_memeplex_withdraw']);
    });

    it('adds an alias that is given to an accepted credential, an empty one included', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);
        const accept = server.tools.get('archon_accept_credential')!.handler;

        expect(expectOk(await accept({ did: 'did:cid:credential' }))).toBe(true);
        expect(runtime.keymaster.addAlias).not.toHaveBeenCalled();

        expect(expectOk(await accept({ did: 'did:cid:credential', alias: 'license' }))).toBe(true);
        expect(runtime.keymaster.addAlias).toHaveBeenLastCalledWith('license', 'did:cid:credential');

        const refusal = 'Invalid parameter: alias must be a non-empty string';
        runtime.keymaster.addAlias.mockRejectedValueOnce(new Error(refusal));
        expect(expectFail(await accept({ did: 'did:cid:credential', alias: '' }))).toContain(refusal);
        expect(runtime.keymaster.addAlias).toHaveBeenLastCalledWith('', 'did:cid:credential');
    });

    it('offers only the grant listing in read-only mode', () => {
        const server = new FakeServer();
        registerArchonTools(server, mockRuntime() as any, { ...baseConfig, readOnly: true });

        expect(['archon_create_grant', 'archon_list_grants', 'archon_update_grant', 'archon_revoke_grant'].filter(name => server.tools.has(name)))
            .toStrictEqual(['archon_list_grants']);
    });

    it('passes a site address to Keymaster, and offers neither site tool in read-only mode', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        expectOk(await server.tools.get('archon_publish_site')!.handler({ url: 'https://example.org/memepool' }));
        expect(runtime.keymaster.publishSite).toHaveBeenCalledWith('https://example.org/memepool');
        expectOk(await server.tools.get('archon_unpublish_site')!.handler({}));
        expect(runtime.keymaster.unpublishSite).toHaveBeenCalledWith();

        const readOnly = new FakeServer();
        registerArchonTools(readOnly, mockRuntime() as any, { ...baseConfig, readOnly: true });

        expect(['archon_publish_site', 'archon_unpublish_site'].filter(name => readOnly.tools.has(name))).toStrictEqual([]);
    });

    it('offers only the Memeplex status in read-only mode', () => {
        const server = new FakeServer();
        registerArchonTools(server, mockRuntime() as any, { ...baseConfig, readOnly: true });

        expect([...server.tools.keys()].filter(name => name.startsWith('archon_memeplex_'))).toStrictEqual(['archon_memeplex_status']);
    });

    describe('archon_cashu_mint', () => {
        function setup(overrides: Record<string, unknown> = {}) {
            const server = new FakeServer();
            const runtime = mockRuntime(overrides);
            registerArchonTools(server, runtime as any, baseConfig);
            return { handler: server.tools.get('archon_cashu_mint')!.handler, keymaster: runtime.keymaster };
        }

        it('returns the quote without paying it', async () => {
            const { handler, keymaster } = setup();

            expect(expectOk(await handler({ amount: 21 }))).toMatchObject({ quote: 'quote-1', request: 'lnbc...' });
            expect(keymaster.payLightningInvoice).not.toHaveBeenCalled();
        });

        it('will not pay without confirmPayment, and creates no quote', async () => {
            const { handler, keymaster } = setup();

            expect(expectFail(await handler({ amount: 21, pay: true }))).toContain('confirmPayment');
            expect(keymaster.createCashuMintQuote).not.toHaveBeenCalled();
            expect(keymaster.payLightningInvoice).not.toHaveBeenCalled();
        });

        it('pays the quote and retries the claim until the mint has seen it', async () => {
            const claim = jest.fn<any>()
                .mockRejectedValueOnce(new Error('Cashu quote not paid'))
                .mockResolvedValueOnce({ amount: 21, mint: 'https://mint.example' });
            const { handler, keymaster } = setup({ claimCashuMintQuote: claim });

            const result = expectOk(await handler({ amount: 21, pay: true, confirmPayment: true, mint: 'https://mint.example', id: 'Alice' }));

            expect(result).toEqual({ quote: 'quote-1', amount: 21, mint: 'https://mint.example' });
            expect(keymaster.resolveDID).toHaveBeenCalledWith('Alice');
            expect(keymaster.createCashuMintQuote).toHaveBeenCalledWith(21, 'https://mint.example', 'did:cid:alice');
            expect(keymaster.payLightningInvoice).toHaveBeenCalledWith('lnbc...', 'did:cid:alice');
            expect(claim).toHaveBeenCalledTimes(2);
            expect(claim).toHaveBeenLastCalledWith('quote-1', 'https://mint.example', 'did:cid:alice');
        });

        it('stays on the identity current when it started', async () => {
            const { handler, keymaster } = setup();

            expectOk(await handler({ amount: 21, pay: true, confirmPayment: true }));

            expect(keymaster.getCurrentId).toHaveBeenCalledTimes(1);
            expect(keymaster.resolveDID).toHaveBeenCalledWith('alice');
            expect(keymaster.payLightningInvoice).toHaveBeenCalledWith('lnbc...', 'did:cid:alice');
        });

        it('names the quote when a failure leaves it unclaimed', async () => {
            const { handler } = setup({ claimCashuMintQuote: jest.fn<any>().mockRejectedValue(new Error('mint is down')) });

            const message = expectFail(await handler({ amount: 21, pay: true, confirmPayment: true }));

            expect(message).toContain('quote-1');
            expect(message).toContain('mint is down');
        });
    });

    it('requires explicit reveal for secret-revealing tools', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_show_mnemonic')!.handler({});

        expect(expectFail(response)).toContain('Invalid input: expected true');
        expect(runtime.keymaster.decryptMnemonic).not.toHaveBeenCalled();
    });

    it('flags a locked wallet as a tool execution error', async () => {
        const server = new FakeServer();
        registerArchonTools(server, { node: mockRuntime().node } as any, { ...baseConfig, passphrase: undefined });

        const response = await server.tools.get('archon_list_ids')!.handler({});

        expect(response.isError).toBe(true);
        expect(expectFail(response)).toBe('ARCHON_PASSPHRASE is required for wallet-backed MCP tools');
    });

    it('validates required inputs', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_create_id')!.handler({});

        expect(expectFail(response)).toContain('expected string, received undefined');
        expect(runtime.keymaster.createId).not.toHaveBeenCalled();
    });

    it('passes optional inputs to keymaster calls', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_create_asset_json')!.handler({
            data: { hello: 'world' },
            alias: 'hello',
            registry: 'hyperswarm',
        });

        expect(expectOk(response)).toBe('did:cid:asset');
        expect(runtime.keymaster.createAsset).toHaveBeenCalledWith(
            { hello: 'world' },
            { alias: 'hello', registry: 'hyperswarm' }
        );
    });

    it('passes historical selectors to verifyResponse only when supplied', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);
        const verify = server.tools.get('archon_verify_response')!.handler;

        expectOk(await verify({ response: 'did:cid:response' }));
        expect(runtime.keymaster.verifyResponse).toHaveBeenLastCalledWith('did:cid:response', undefined);

        expectOk(await verify({ response: 'did:cid:response', versionTime: '2026-01-01T00:00:00Z', versionSequence: 2 }));
        expect(runtime.keymaster.verifyResponse).toHaveBeenLastCalledWith(
            'did:cid:response',
            { versionTime: '2026-01-01T00:00:00Z', versionSequence: 2 }
        );

        expect(expectFail(await verify({ response: 'did:cid:response', versionSequence: 0 }))).toMatch(/versionSequence/);
    });

    // Zod strips unknown keys on parse, so a schema that omits an extension point does not
    // reject data -- it silently deletes it. These two tools carry types that declare
    // `[key: string]: any`, and losing those keys would corrupt a restored wallet or erase
    // a credential's claims, so the schemas must passthrough.
    it('preserves custom metadata when restoring a wallet', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const wallet = {
            version: 2 as const,
            seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' }, customSeedField: 'keep' },
            counter: 4,
            ids: { alice: { did: 'did:cid:alice', account: 0, index: 1, owned: ['did:cid:asset'], customIdField: 'keep' } },
            current: 'alice',
            aliases: { bob: 'did:cid:bob' },
            customWalletField: 'keep',
        };

        expectOk(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet, confirm: true }));

        // Byte-identical: nothing added, nothing dropped.
        expect(runtime.keymaster.saveWallet).toHaveBeenCalledWith(wallet, true);
    });

    it('preserves credential claims when updating a credential', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const credential = {
            '@context': ['https://www.w3.org/ns/credentials/v2'],
            type: ['VerifiableCredential'],
            issuer: 'did:cid:issuer',
            validFrom: '2026-01-01T00:00:00Z',
            credentialSubject: { id: 'did:cid:alice', name: 'Alice', age: 30 },
            proof: { type: 'SomeOtherSignature2030', proofValue: 'z1' },
        };

        expectOk(await server.tools.get('archon_update_credential')!.handler({ did: 'did:cid:vc', credential }));

        // The claims under credentialSubject survive, and so does an unmodelled proof --
        // updateCredential deletes and re-signs it, so constraining it would reject
        // credentials keymaster accepts.
        expect(runtime.keymaster.updateCredential).toHaveBeenCalledWith('did:cid:vc', credential);
    });

    it('rejects malformed input at the tool boundary', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const poll = server.tools.get('archon_create_poll')!.handler;
        const base = { version: 2 as const, name: 'Poll', description: 'd', options: ['a', 'b'], deadline: '2099-01-01' };

        expect(expectFail(await poll({ config: { ...base, options: ['only-one'] } }))).toMatch(/options/);
        expect(expectFail(await poll({ config: { ...base, version: 1 } }))).toMatch(/version/);
        expect(expectFail(await poll({ config: { ...base, name: '' } }))).toMatch(/name/);

        // Previously accepted and passed to keymaster, which failed deeper in.
        expect(expectFail(await poll({ config: { title: 'Poll', options: ['yes', 'no'] } }))).toMatch(/version|name|description|deadline/);
        expect(runtime.keymaster.createPoll).not.toHaveBeenCalled();

        const dmail = server.tools.get('archon_create_dmail')!.handler;
        expect(expectFail(await dmail({ message: { to: [], subject: 's', body: 'b' } }))).toMatch(/to/);
        expect(expectFail(await dmail({ message: { to: ['did:cid:bob'], subject: '', body: 'b' } }))).toMatch(/subject/);
    });

    it('passes an omitted dmail cc through untouched', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // This schema used to default cc, purely to dodge keymaster throwing
        // InvalidParameterError('list') on an absent one. That is fixed at the
        // root (#424), so the tool now forwards what the caller sent and
        // keymaster normalises it -- one layer doing the job instead of two.
        expectOk(await server.tools.get('archon_create_dmail')!.handler({
            message: { to: ['did:cid:bob'], subject: 'hi', body: 'hello' },
        }));

        expect(runtime.keymaster.createDmail).toHaveBeenCalledWith(
            { to: ['did:cid:bob'], subject: 'hi', body: 'hello' },
            undefined
        );
    });

    it('accepts both wallet forms on restore', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // StoredWallet is a union; saveWallet decrypts the encrypted form itself. Neither
        // form holds a plaintext secret -- the seed is passphrase-encrypted in both, and only
        // the metadata (counter/ids/aliases) differs in whether it is wrapped in `enc`.
        const encrypted = { version: 2, seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' } }, enc: 'ciphertext' };
        expectOk(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet: encrypted, confirm: true }));
        expect(runtime.keymaster.saveWallet).toHaveBeenCalledWith(encrypted, true);

        const unencryptedMetadata = { version: 2, seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' } }, counter: 1, ids: {} };
        expectOk(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet: unencryptedMetadata, confirm: true }));
        expect(runtime.keymaster.saveWallet).toHaveBeenLastCalledWith(unencryptedMetadata, true);

        // Neither branch matches, so the union rejects rather than guessing.
        expect(expectFail(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet: { seed: {} }, confirm: true }))).toMatch(/enc|counter|ids|mnemonicEnc/);
    });

    it('accepts a v1 wallet and preserves its legacy names field', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // keymaster's upgradeWallet renames `names` to `aliases` for v1 wallets, so the
        // schema must not drop `names` before it ever gets there -- passthrough carries it.
        const v1 = {
            version: 1,
            seed: { mnemonicEnc: { salt: 's', iv: 'i', data: 'd' } },
            counter: 2,
            ids: {},
            names: { bob: 'did:cid:bob' },
        };

        expectOk(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet: v1, confirm: true }));
        expect(runtime.keymaster.saveWallet).toHaveBeenCalledWith(v1, true);

        // A v3 wallet keeps its owned lists in the backend's owned store, and is accepted.
        expectOk(await server.tools.get('archon_restore_wallet_file')!.handler({ wallet: { ...v1, version: 3 }, confirm: true }));

        // Both guards require version 1|2|3, so a v4 wallet is rejected at the boundary
        // rather than reaching keymaster's "Unsupported wallet version." deeper in.
        expect(expectFail(await server.tools.get('archon_restore_wallet_file')!.handler({
            wallet: { ...v1, version: 4 }, confirm: true,
        }))).toMatch(/version/);
    });

    it('returns vault items and dmail attachments as resource blocks', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.lookupDID.mockResolvedValue('did:cid:vault');
        runtime.keymaster.getVaultItem.mockResolvedValue(Buffer.from('item'));
        runtime.keymaster.getDmailAttachment.mockResolvedValue(Buffer.from('item'));
        runtime.keymaster.listVaultItems.mockResolvedValue({ 'hello.txt': { cid: 'bafy', type: 'text/plain' } });
        registerArchonTools(server, runtime as any, baseConfig);

        const vault: any = await server.tools.get('archon_get_vault_item')!.handler({ id: 'my-vault', item: 'hello.txt' });

        expect(vault.content).toStrictEqual([
            {
                type: 'resource',
                // The item has no DID of its own, so it is addressed as a fragment on the
                // container's DID -- and the DID, not the alias it was called with.
                resource: { uri: 'did:cid:vault#hello.txt', mimeType: 'text/plain', blob: Buffer.from('item').toString('base64') },
            },
            { type: 'text', text: JSON.stringify({ name: 'hello.txt', mimeType: 'text/plain' }) },
        ]);
        expect(vault.structuredContent).toStrictEqual({ name: 'hello.txt', mimeType: 'text/plain' });

        // A dmail attachment is a vault item, so it produces the same shape.
        const attachment: any = await server.tools.get('archon_get_dmail_attachment')!.handler({ did: 'did:cid:vault', name: 'hello.txt' });
        expect(attachment.content[0].resource.uri).toBe('did:cid:vault#hello.txt');
        expect(attachment.content[0].mimeType ?? attachment.content[0].resource.mimeType).toBe('text/plain');
    });

    it('falls back to a generic mimeType when the vault recorded none', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.lookupDID.mockResolvedValue('did:cid:vault');
        runtime.keymaster.listVaultItems.mockResolvedValue({ 'hello.txt': { cid: 'bafy' } });
        registerArchonTools(server, runtime as any, baseConfig);

        const vault: any = await server.tools.get('archon_get_vault_item')!.handler({ id: 'my-vault', item: 'hello.txt' });

        expect(vault.content[0].resource.mimeType).toBe('application/octet-stream');
    });

    it('returns null for a vault item that does not exist', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.getVaultItem.mockResolvedValue(null);
        registerArchonTools(server, runtime as any, baseConfig);

        expect(expectOk(await server.tools.get('archon_get_vault_item')!.handler({ id: 'my-vault', item: 'nope.txt' }))).toBeNull();
        // No point paying for the metadata decrypt when there are no bytes.
        expect(runtime.keymaster.listVaultItems).not.toHaveBeenCalled();
    });

    it('passes inline base64 payloads to file-like tools', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_create_asset_file')!.handler({
            file: {
                name: 'hello.txt',
                mimeType: 'text/plain',
                data: Buffer.from('hello').toString('base64'),
            },
            alias: 'hello',
        });

        expect(expectOk(response)).toBe('did:cid:file');
        expect(runtime.keymaster.createFile).toHaveBeenCalledWith(
            Buffer.from('hello'),
            { alias: 'hello', filename: 'hello.txt', contentType: 'text/plain' }
        );
    });

    it('returns an image asset as an image content block', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_image')!.handler({ id: 'did:cid:image' });

        expect(response.isError).toBeUndefined();
        const metadata = { name: 'image.png', mimeType: 'image/png', image: { width: 1, height: 1 } };
        expect(response.content).toStrictEqual([
            { type: 'image', data: Buffer.from('image').toString('base64'), mimeType: 'image/png' },
            { type: 'text', text: JSON.stringify(metadata) },
        ]);
        expect(response.structuredContent).toStrictEqual(metadata);
    });

    it('returns a file asset as an embedded resource content block', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // A file asset's DID document carries the file's summary -- cid, filename, type and
        // bytes -- with the data itself behind the CID.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'file.txt', type: 'text/plain', bytes: 4 } });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'file-alias' });

        expect(response.isError).toBeUndefined();
        expect(response.content).toStrictEqual([
            {
                type: 'resource',
                resource: {
                    uri: 'did:cid:file',
                    mimeType: 'text/plain',
                    blob: Buffer.from('file').toString('base64'),
                },
            },
            { type: 'text', text: JSON.stringify({ name: 'file.txt', mimeType: 'text/plain' }) },
        ]);
        expect(response.structuredContent).toStrictEqual({ name: 'file.txt', mimeType: 'text/plain' });
        // Resolved once, then getFile is handed the DID rather than the alias: getFile
        // resolves internally too, and resolving an alias decrypts the wallet.
        expect(runtime.keymaster.lookupDID).toHaveBeenCalledTimes(1);
        expect(runtime.keymaster.lookupDID).toHaveBeenCalledWith('file-alias');
        expect(runtime.keymaster.getFile).toHaveBeenCalledWith('did:cid:file');
    });

    it('defaults the mimeType and drops absent metadata from both mirrors', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', bytes: 4 } });
        runtime.keymaster.getFile.mockResolvedValue({ data: Buffer.from('file') });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect((response.content[0] as any).resource.mimeType).toBe('application/octet-stream');
        // structuredContent must be exactly the text block's payload: an absent filename
        // is dropped by both, not left as an undefined key on one side.
        expect(response.structuredContent).toStrictEqual({ mimeType: 'application/octet-stream' });
        expect(JSON.parse(response.content[1].text)).toStrictEqual(response.structuredContent);
    });

    it('links a large file asset instead of inlining it, without fetching the data', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        const bytes = baseConfig.inlineLimit + 1;
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'big.pdf', type: 'application/pdf', bytes } });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect(response.content).toStrictEqual([
            { type: 'resource_link', uri: 'did:cid:file', name: 'big.pdf', mimeType: 'application/pdf', size: bytes },
            { type: 'text', text: JSON.stringify({ name: 'big.pdf', mimeType: 'application/pdf', bytes, linked: true }) },
        ]);
        // The whole point: the bytes never left the gatekeeper, let alone entered the
        // model's context. Size came from the DID document.
        expect(runtime.keymaster.getFile).not.toHaveBeenCalled();
    });

    it('inlines a file asset exactly at the limit', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // The limit is inclusive: at the boundary it still embeds.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'edge.txt', type: 'text/plain', bytes: baseConfig.inlineLimit } });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect(response.content[0].type).toBe('resource');
        expect(runtime.keymaster.getFile).toHaveBeenCalled();
    });

    it('links a file asset whose size is unknown', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // An asset with no recorded `bytes` could be any size, so it is linked rather than
        // gambled on. No `size` is advertised, because none is known.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'mystery.bin' } });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect(response.content[0]).toStrictEqual({
            type: 'resource_link',
            uri: 'did:cid:file',
            name: 'mystery.bin',
            mimeType: 'application/octet-stream',
        });
        expect(response.structuredContent).toStrictEqual({ name: 'mystery.bin', mimeType: 'application/octet-stream', linked: true });
        expect(runtime.keymaster.getFile).not.toHaveBeenCalled();
    });

    it('links every file when the limit is zero, including an empty one', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // 0 means link everything. A `bytes > limit` test would inline this one, since
        // 0 > 0 is false -- contradicting the documented escape hatch on the one file where
        // nobody would notice until they relied on it.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'empty.txt', type: 'text/plain', bytes: 0 } });
        registerArchonTools(server, runtime as any, { ...baseConfig, inlineLimit: 0 });

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect(response.content[0].type).toBe('resource_link');
        expect(runtime.keymaster.getFile).not.toHaveBeenCalled();
    });

    it('inlines an empty file under a normal limit', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'empty.txt', type: 'text/plain', bytes: 0 } });
        runtime.keymaster.getFile.mockResolvedValue({ filename: 'empty.txt', type: 'text/plain', data: Buffer.alloc(0) });
        registerArchonTools(server, runtime as any, baseConfig);

        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });

        expect(response.content[0].type).toBe('resource');
        expect(response.content[0].resource.blob).toBe('');
    });

    it('inlines everything when the limit is raised', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafy', filename: 'big.pdf', type: 'application/pdf', bytes: 10_000_000 } });
        registerArchonTools(server, runtime as any, { ...baseConfig, inlineLimit: Number.MAX_SAFE_INTEGER });

        // The escape hatch for clients that ignore resource links.
        const response: any = await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' });
        expect(response.content[0].type).toBe('resource');
    });

    // null now means one thing only: the DID is not that kind of asset. It is no longer
    // also how an unfetchable CID is reported -- see the next two tests.
    it('returns null when the DID is not a file or image asset', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.getImage.mockResolvedValue(null);
        runtime.keymaster.getFile.mockResolvedValue(null);
        runtime.keymaster.resolveAsset.mockResolvedValue({ hello: 'world' });
        registerArchonTools(server, runtime as any, baseConfig);

        expect(expectOk(await server.tools.get('archon_get_asset_image')!.handler({ id: 'did:cid:image' }))).toBeNull();
        expect(expectOk(await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' }))).toBeNull();
    });

    it('errors when a file asset\'s bytes cannot be fetched', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // The asset IS a file asset and small enough to inline, but the gatekeeper cannot
        // fetch its CID: getFile hands back the file minus its data.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafyUNPINNED', filename: 'gone.txt', type: 'text/plain', bytes: 4 } });
        runtime.keymaster.getFile.mockResolvedValue({ filename: 'gone.txt', type: 'text/plain', cid: 'bafyUNPINNED' });
        registerArchonTools(server, runtime as any, baseConfig);

        const message = expectFail(await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' }));

        // Reported as a failure rather than as "this asset has no data", and the CID is
        // named so the failure is diagnosable.
        expect(message).toMatch(/unavailable/i);
        expect(message).toContain('bafyUNPINNED');
    });

    it('names the CID that was actually fetched, not the one resolved earlier', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // getFile resolves the asset again, and an asset is mutable, so the document can
        // change between the two resolves. The CID whose fetch failed is getFile's.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafySTALE', filename: 'gone.txt', type: 'text/plain', bytes: 4 } });
        runtime.keymaster.getFile.mockResolvedValue({ filename: 'gone.txt', type: 'text/plain', cid: 'bafyCURRENT' });
        registerArchonTools(server, runtime as any, baseConfig);

        const message = expectFail(await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' }));

        expect(message).toContain('bafyCURRENT');
        expect(message).not.toContain('bafySTALE');
    });

    it('falls back to the resolved CID when getFile returns nothing', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        // The same race the other way: the asset stopped being a file asset between the
        // resolves, so getFile has no CID to offer.
        runtime.keymaster.resolveAsset.mockResolvedValue({ file: { cid: 'bafySTALE', filename: 'gone.txt', type: 'text/plain', bytes: 4 } });
        runtime.keymaster.getFile.mockResolvedValue(null);
        registerArchonTools(server, runtime as any, baseConfig);

        expect(expectFail(await server.tools.get('archon_get_asset_file')!.handler({ id: 'did:cid:file' }))).toContain('bafySTALE');
    });

    it('errors when an image asset\'s bytes cannot be fetched', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        runtime.keymaster.getImage.mockResolvedValue({ file: { filename: 'gone.png', type: 'image/png', cid: 'bafyGONE' }, image: { width: 1, height: 1 } });
        registerArchonTools(server, runtime as any, baseConfig);

        const message = expectFail(await server.tools.get('archon_get_asset_image')!.handler({ id: 'did:cid:image' }));

        expect(message).toMatch(/unavailable/i);
        expect(message).toContain('bafyGONE');
    });

    it('redacts secrets from tool errors', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime({
            listIds: jest.fn<any>().mockRejectedValue(
                new Error('failed ARCHON_PASSPHRASE="my secret phrase" recoveryPhrase=seed words nsec=nsec-secret bolt11=lnbc-secret https://user:pass@bitcoin-mainnet.g.alchemy.com/v3/api-token?api_key=123')
            ),
        });
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_list_ids')!.handler({});
        const error = expectFail(response);

        expect(error).toContain('ARCHON_PASSPHRASE=<redacted>');
        expect(error).toContain('https://<redacted>@bitcoin-mainnet.g.alchemy.com/v3/<redacted>?api_key=<redacted>');
        expect(error).not.toContain('secret');
        expect(error).not.toContain('phrase');
        expect(error).not.toContain('seed');
        expect(error).not.toContain('words');
        expect(error).not.toContain('nsec-secret');
        expect(error).not.toContain('lnbc-secret');
        expect(error).not.toContain('api-token');
    });
});

// The suite above drives every tool with fully-populated arguments, which leaves
// the "argument omitted" and failure sides of the optional branches untaken.
// These cover the other side.

describe('optional argument branches', () => {
    it('decodes an inline attachment as base64 by default and as utf8 when asked', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_add_vault_item')!.handler({
            id: 'did:cid:vault',
            item: { name: 'a.txt', data: Buffer.from('hello').toString('base64') },
        });
        expect(runtime.keymaster.addVaultItem).toHaveBeenLastCalledWith(
            'did:cid:vault', 'a.txt', Buffer.from('hello'),
        );

        await server.tools.get('archon_add_vault_item')!.handler({
            id: 'did:cid:vault',
            item: { name: 'b.txt', data: 'hello', encoding: 'utf8' },
        });
        expect(runtime.keymaster.addVaultItem).toHaveBeenLastCalledWith(
            'did:cid:vault', 'b.txt', Buffer.from('hello'),
        );
    });

    it('falls back to a default name when inline data carries none', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_add_vault_item')!.handler({
            id: 'did:cid:vault',
            item: { data: Buffer.from('x').toString('base64') },
        });
        expect(runtime.keymaster.addVaultItem).toHaveBeenLastCalledWith(
            'did:cid:vault', 'item', expect.anything(),
        );

        await server.tools.get('archon_add_dmail_attachment')!.handler({
            did: 'did:cid:dmail',
            attachment: { data: Buffer.from('x').toString('base64') },
        });
        expect(runtime.keymaster.addDmailAttachment).toHaveBeenLastCalledWith(
            expect.anything(), 'attachment', expect.anything(),
        );
    });

    it('resolves the current ID when none is supplied, and errors when there is none', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_resolve_id')!.handler({});
        expect(runtime.keymaster.getCurrentId).toHaveBeenCalled();
        expect(runtime.keymaster.resolveDID).toHaveBeenLastCalledWith('alice', undefined);

        const noCurrent = new FakeServer();
        const empty = mockRuntime({ getCurrentId: jest.fn<any>().mockResolvedValue(null) });
        registerArchonTools(noCurrent, empty as any, baseConfig);

        const response = await noCurrent.tools.get('archon_resolve_id')!.handler({});
        expect(response.isError).toBe(true);
        expect(response.content[0].text).toContain('No current ID');
    });

    it('passes listAliases options only when includeIds is supplied', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_list_aliases')!.handler({});
        expect(runtime.keymaster.listAliases).toHaveBeenLastCalledWith(undefined);

        await server.tools.get('archon_list_aliases')!.handler({ includeIds: true });
        expect(runtime.keymaster.listAliases).toHaveBeenLastCalledWith({ includeIDs: true });

        // `false` is a real choice and must survive rather than collapsing to undefined.
        await server.tools.get('archon_list_aliases')!.handler({ includeIds: false });
        expect(runtime.keymaster.listAliases).toHaveBeenLastCalledWith({ includeIDs: false });
    });

    it('stores a null property when no value is given', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_set_property')!.handler({ id: 'did:cid:asset', key: 'k' });

        expect(runtime.keymaster.mergeData).toHaveBeenLastCalledWith('did:cid:asset', { k: null });
    });

    it('defaults an image mime type when the asset does not declare one', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime({
            getImage: jest.fn<any>().mockResolvedValue({
                file: { data: Buffer.from('png'), filename: 'x.png' },
                image: { width: 1, height: 1 },
            }),
        });
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_get_asset_image')!.handler({ id: 'did:cid:image' });
        const imageBlock = response.content.find((block: any) => block.type === 'image');

        expect(imageBlock.mimeType).toBe('application/octet-stream');
    });
});

describe('failure and empty-result branches', () => {
    it('reports proofValid false when the credential is missing', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime({ getCredential: jest.fn<any>().mockResolvedValue(null) });
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_view_credential')!.handler({ did: 'did:cid:vc' });

        expect(expectOk(response)).toStrictEqual({ credential: null, proofValid: false });
        expect(runtime.keymaster.verifyProof).not.toHaveBeenCalled();
    });

    it('returns undefined for a property when the DID data is not an object', async () => {
        for (const didDocumentData of [undefined, null, 'a string', ['an', 'array'], 42]) {
            const server = new FakeServer();
            const runtime = mockRuntime({
                resolveDID: jest.fn<any>().mockResolvedValue({ didDocumentData }),
            });
            registerArchonTools(server, runtime as any, baseConfig);

            const response = await server.tools.get('archon_get_property')!.handler({
                id: 'did:cid:asset',
                key: 'anything',
            });

            // Guarding stops an index into a string or array returning a nonsense value.
            expect(expectOk(response)).toBeUndefined();
        }
    });

    it('returns null when a dmail attachment has no bytes', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime({ getDmailAttachment: jest.fn<any>().mockResolvedValue(null) });
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_get_dmail_attachment')!.handler({
            did: 'did:cid:dmail',
            name: 'missing.txt',
        });

        expect(expectOk(response)).toBeNull();
    });

    it('rejects a non-object payload for signing', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // The schema itself rejects most non-objects, so drive signableJson's own
        // guard with an array — which JsonObjectSchema admits but signing must not.
        for (const object of [['an', 'array'], 'a string', 42, null]) {
            const response = await server.tools.get('archon_sign_file')!.handler({ object });
            expect([JSON.stringify(object), response.isError]).toEqual([JSON.stringify(object), true]);
        }
    });
});

describe('tool registration fallbacks', () => {
    // An older MCP server exposes `tool()` rather than `registerTool()`.
    class LegacyServer {
        tools = new Map<string, { shape: any; handler: ToolHandler }>();

        tool(name: string, _description: string, shape: any, handler: ToolHandler) {
            this.tools.set(name, { shape, handler });
        }
    }

    it('registers through the legacy tool() API when registerTool is absent', async () => {
        const server = new LegacyServer();
        const runtime = mockRuntime();

        registerArchonTools(server as any, runtime as any, baseConfig);

        expect(server.tools.size).toBe(ARCHON_MCP_TOOL_DEFINITIONS.length);
        const response = await server.tools.get('archon_list_registries')!.handler({});
        expect(expectOk(response)).toStrictEqual(['hyperswarm']);
    });

    it('throws when the server supports neither registration API', () => {
        expect(() => registerArchonTools({} as any, mockRuntime() as any, baseConfig))
            .toThrow(/does not support tool registration/);
    });

    it('defaults missing arguments to an empty object', async () => {
        const server = new FakeServer();
        const runtime = mockRuntime();
        registerArchonTools(server, runtime as any, baseConfig);

        // No argument at all, rather than {} — the schema still has to parse.
        const response = await server.tools.get('archon_list_registries')!.handler();

        expect(expectOk(response)).toStrictEqual(['hyperswarm']);
    });
});

// Both CLIs provision inside create-id, because it may run before a wallet
// exists. The MCP tool of the same name has to make the same call, or a fresh
// machine gets 'Wallet not found' from the first example in the README.
describe('archon_create_id provisions like its CLI counterpart', () => {
    it('loads or creates the wallet before creating the id', async () => {
        const calls: string[] = [];
        const runtime = mockRuntime({
            loadOrCreateWallet: jest.fn<any>().mockImplementation(async () => { calls.push('loadOrCreateWallet'); return { version: 2, ids: {} }; }),
            createId: jest.fn<any>().mockImplementation(async () => { calls.push('createId'); return 'did:cid:new'; }),
        });
        const server = new FakeServer();
        registerArchonTools(server, runtime as any, baseConfig);

        await server.tools.get('archon_create_id')!.handler({ name: 'alice' });

        expect(calls).toEqual(['loadOrCreateWallet', 'createId']);
    });
});

// Reading never creates, so on a fresh machine every wallet-backed tool refuses.
// The refusal has to name the tools that provision, or an agent is left to guess.
describe('a missing wallet names its remedy', () => {
    it('appends the provisioning tools to WalletNotFoundError', async () => {
        const runtime = mockRuntime({ listIds: jest.fn<any>().mockRejectedValue(new WalletNotFoundError()) });
        const server = new FakeServer();
        registerArchonTools(server, runtime as any, baseConfig);

        const response = await server.tools.get('archon_list_ids')!.handler({});

        expect(response.isError).toBe(true);
        expect(response.content[0].text).toContain('Wallet not found');
        expect(response.content[0].text).toContain('archon_create_wallet');
    });
});
