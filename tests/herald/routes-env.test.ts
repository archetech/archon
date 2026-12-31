import { jest } from '@jest/globals';
import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';

// config.ts reads the environment at module-evaluation time, so these must be set
// before the dynamic import below. They live in their own file because the main
// routes suite needs them UNSET — a webhook secret would otherwise have to be
// threaded through every inbound-email test, and TOR_PROXY would change the
// LNURLp fetch path for all of them.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'herald-env-'));
process.env.ARCHON_HERALD_JWT_KEY_PATH = path.join(tmpDir, 'oauth-signing-key.json');
process.env.ARCHON_HERALD_DOMAIN = 'archon.test';
process.env.ARCHON_HERALD_NAME = 'name-service';
process.env.ARCHON_HERALD_WEBHOOK_SECRET = 'hook-secret';
process.env.ARCHON_HERALD_TOR_PROXY = 'tor-host:9150';

let createHeraldRoutes: any;
let logSpy: any;
let warnSpy: any;
let errorSpy: any;

beforeAll(async () => {
    ({ createHeraldRoutes } = await import('../../services/herald/server/src/routes.ts'));
});

beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
    jest.restoreAllMocks();
});

afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
});

function createDb(users: Record<string, any> = {}) {
    return {
        getUser: jest.fn<any>(async (did: string) => users[did] ?? null),
        setUser: jest.fn<any>(async () => {}),
        deleteUser: jest.fn<any>(async () => true),
        listUsers: jest.fn<any>(async () => users),
        findDidByName: jest.fn<any>(async (name: string) =>
            Object.entries(users).find(([, u]: any) => u.name === name)?.[0] ?? null),
        setReplyToken: jest.fn<any>(), getReplyToken: jest.fn<any>(),
        deleteExpiredReplyTokens: jest.fn<any>(async () => 0),
        setEmailMapping: jest.fn<any>(), getEmailMapping: jest.fn<any>(),
    };
}

function mount(overrides: { db?: any; keymaster?: any; emailBridge?: any } = {}) {
    const ctx: any = {
        keymaster: overrides.keymaster ?? {},
        db: overrides.db ?? createDb(),
        emailBridge: overrides.emailBridge ?? null,
        serviceDID: 'did:cid:service',
    };

    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use((req: any, _res, next) => {
        req.session = { destroy: (cb: any) => cb?.() };
        next();
    });
    const { router } = createHeraldRoutes(ctx);
    app.use(router);

    return { app, ctx };
}

describe('inbound email webhook secret', () => {
    function bridge() {
        return {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            parseInboundEmail: jest.fn<any>((body: any) =>
                body.from && body.to ? { ...body, subject: body.subject ?? '', text: body.text ?? '' } : null),
            extractReplyToken: jest.fn<any>().mockReturnValue(null),
            extractEmailAddress: jest.fn<any>((v: string) => v),
            extractRecipientName: jest.fn<any>().mockReturnValue(null),
            lookupToken: jest.fn<any>().mockResolvedValue(null),
            storeEmailMapping: jest.fn<any>().mockResolvedValue(undefined),
        };
    }

    it('rejects a request with no secret when one is configured', async () => {
        const { app } = mount({ emailBridge: bridge() });

        const response = await request(app)
            .post('/api/inbound-email')
            .send({ from: 'a@b.com', to: 'alice@archon.test' });

        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: 'Unauthorized' });
    });

    it('rejects a request whose secret does not match', async () => {
        const { app } = mount({ emailBridge: bridge() });

        const response = await request(app)
            .post('/api/inbound-email?secret=wrong')
            .send({ from: 'a@b.com', to: 'alice@archon.test' });

        expect(response.status).toBe(401);
    });

    it('rejects a secret that only begins with the configured one, and a repeated parameter', async () => {
        const { app } = mount({ emailBridge: bridge() });

        for (const query of ['secret=hook-secret-and-more', 'secret=hook-secret&secret=hook-secret']) {
            const response = await request(app)
                .post(`/api/inbound-email?${query}`)
                .send({ from: 'a@b.com', to: 'alice@archon.test' });

            expect(response.status).toBe(401);
        }
    });

    it('accepts a request carrying the configured secret', async () => {
        const { app } = mount({ emailBridge: bridge() });

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .send({ from: 'a@b.com', to: 'postmaster@archon.test' });

        // Past the gate: it reaches the recipient resolution and ignores the mail.
        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, action: 'no-recipient-ignored' });
    });

    it('checks the secret before parsing the body', async () => {
        const eb = bridge();
        const { app } = mount({ emailBridge: eb });

        await request(app).post('/api/inbound-email').send({ nonsense: true });

        // An unauthenticated caller must not reach the parser at all.
        expect(eb.parseInboundEmail).not.toHaveBeenCalled();
    });
});

describe('inbound email attachments', () => {
    let EmailBridge: any;

    beforeAll(async () => {
        ({ EmailBridge } = await import('../../services/herald/server/src/email-bridge.ts'));
    });

    function setup(addDmailAttachment?: (did: string, name: string, buffer: Buffer) => Promise<boolean>, replyToken = false) {
        const calls: string[] = [];
        const keymaster = {
            setCurrentId: jest.fn<any>().mockResolvedValue(true),
            createDmail: jest.fn<any>(async () => { calls.push('create'); return 'did:cid:dmail'; }),
            addDmailAttachment: jest.fn<any>(async (did: string, name: string, buffer: Buffer) => {
                calls.push(`attach ${name}`);
                return addDmailAttachment ? addDmailAttachment(did, name, buffer) : true;
            }),
            sendDmail: jest.fn<any>(async () => { calls.push('send'); return 'did:cid:notice'; }),
        };
        const emailBridge = {
            isConfigured: jest.fn<any>().mockReturnValue(true),
            parseInboundEmail: jest.fn<any>((body: any) =>
                body.from && body.to ? { ...body, subject: body.subject ?? '', text: body.text ?? '' } : null),
            extractReplyToken: jest.fn<any>().mockReturnValue(replyToken ? 'tok' : null),
            extractEmailAddress: jest.fn<any>((v: string) => v),
            extractRecipientName: jest.fn<any>().mockReturnValue('alice'),
            lookupToken: jest.fn<any>().mockResolvedValue(
                replyToken ? { senderDid: 'did:cid:carol', originalDmailDid: 'did:cid:original' } : null),
            storeEmailMapping: jest.fn<any>().mockResolvedValue(undefined),
            attachmentNames: (names: (string | undefined)[]) => EmailBridge.prototype.attachmentNames(names),
        };
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        const { app } = mount({ keymaster, emailBridge, db });
        return { app, keymaster, calls };
    }

    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

    it('delivers an email with attachments, adding each to the dmail before it is sent', async () => {
        const { app, keymaster, calls } = setup();

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test')
            .field('subject', 'Photo')
            .field('text', 'See attached.')
            .field('attachments', '2')
            .attach('attachment1', png, 'photo.png')
            .attach('attachment2', Buffer.from('notes'), 'notes.txt');

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, action: 'delivered', dmailDid: 'did:cid:dmail' });
        expect(keymaster.createDmail.mock.calls[0][0]).toMatchObject({ to: ['did:cid:alice'], body: 'See attached.' });
        expect(keymaster.addDmailAttachment).toHaveBeenCalledWith('did:cid:dmail', 'photo.png', png, { identity: 'name-service' });
        expect(keymaster.addDmailAttachment).toHaveBeenCalledWith('did:cid:dmail', 'notes.txt', Buffer.from('notes'), { identity: 'name-service' });
        expect(calls).toEqual(['create', 'attach photo.png', 'attach notes.txt', 'send']);
        expect(keymaster.createDmail.mock.calls[0][1]).toEqual({ registry: 'hyperswarm', controller: 'name-service' });
        expect(keymaster.sendDmail).toHaveBeenCalledWith('did:cid:dmail', { identity: 'name-service' });
        expect(keymaster.setCurrentId).not.toHaveBeenCalled();
    });

    it('adds attachments to a reply before it is sent', async () => {
        const { app, keymaster, calls } = setup(undefined, true);

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'reply+tok@parse.archon.test')
            .field('text', 'Reply with files.')
            .attach('attachment1', png, 'photo.png')
            .attach('attachment2', Buffer.from('notes'), 'notes.txt');

        expect(response.body).toEqual({ ok: true, action: 'delivered', dmailDid: 'did:cid:dmail' });
        expect(keymaster.createDmail.mock.calls[0][0]).toMatchObject({ to: ['did:cid:carol'], reference: 'did:cid:original' });
        expect(calls).toEqual(['create', 'attach photo.png', 'attach notes.txt', 'send']);
    });

    it('logs an attachment the Keymaster does not add, and delivers the rest', async () => {
        const { app, calls } = setup(async (_did, name) => name !== 'photo.png');

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test')
            .attach('attachment1', png, 'photo.png')
            .attach('attachment2', Buffer.from('notes'), 'notes.txt');

        expect(response.body.action).toBe('delivered');
        expect(calls).toEqual(['create', 'attach photo.png', 'attach notes.txt', 'send']);
        expect(warnSpy).toHaveBeenCalledWith('Inbound email attachment attachment1 not added to did:cid:dmail');
    });

    it('still delivers the email when the Keymaster refuses an attachment', async () => {
        const { app, calls } = setup(async (_did, name) => {
            if (name === 'photo.png') throw new Error('too large');
            return true;
        });

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test')
            .field('text', 'Two files.')
            .attach('attachment1', png, 'photo.png')
            .attach('attachment2', Buffer.from('notes'), 'notes.txt');

        expect(response.body.action).toBe('delivered');
        expect(calls).toEqual(['create', 'attach photo.png', 'attach notes.txt', 'send']);
    });

    it('accepts a text part larger than 1 MB', async () => {
        const { app, keymaster } = setup();
        const html = '<p>' + 'x'.repeat(1_500_000) + '</p>';

        const response = await request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test')
            .field('text', 'Newsletter')
            .field('html', html);

        expect(response.body.action).toBe('delivered');
        expect(keymaster.createDmail).toHaveBeenCalled();
    });

    it('answers 200 without delivering an email with more attachments than the limit', async () => {
        const { app, keymaster } = setup();
        let req = request(app)
            .post('/api/inbound-email?secret=hook-secret')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test');
        for (let i = 1; i <= 51; i++) req = req.attach(`attachment${i}`, Buffer.from(`file ${i}`), `f${i}.txt`);

        const response = await req;

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ ok: true, action: 'too-large' });
        expect(keymaster.createDmail).not.toHaveBeenCalled();
    });

    it('refuses a request without the secret before reading its attachments', async () => {
        const { app, keymaster } = setup();

        const response = await request(app)
            .post('/api/inbound-email')
            .field('from', 'bob@example.com')
            .field('to', 'alice@archon.test')
            .attach('attachment1', png, 'photo.png');

        expect(response.status).toBe(401);
        expect(keymaster.createDmail).not.toHaveBeenCalled();
    });
});

describe('LNURLp callback over Tor', () => {
    const originalFetch = global.fetch;

    afterEach(() => { global.fetch = originalFetch; });

    function withEndpoint(endpoint: string) {
        const db = createDb({ 'did:cid:alice': { name: 'alice' } });
        return mount({
            db,
            keymaster: {
                resolveDID: jest.fn<any>().mockResolvedValue({
                    didDocument: { service: [{ type: 'Lightning', serviceEndpoint: endpoint }] },
                }),
            },
        });
    }

    it('routes an .onion endpoint through the configured SOCKS proxy', async () => {
        const { app } = withEndpoint('http://abcd.onion/invoice');
        // The onion request must use undici's fetch, not the global one: a
        // dispatcher built on fetch-socks's undici is rejected by Node's built-in
        // fetch with "invalid onRequestStart method" (#916). Failing that way here
        // is what a regression would look like, so the global fetch is left as a
        // trap -- if the onion path ever goes back through it, this test sees no
        // call on socksFetchMock and fails.
        const socksFetchMock = jest.fn<any>().mockResolvedValue({ ok: true, json: async () => ({ pr: 'lnbc1' }) });
        const { socksEgress } = await import('../../services/herald/server/src/routes.ts');
        const realSocksFetch = socksEgress.fetch;
        socksEgress.fetch = socksFetchMock as any;
        const globalTrap = jest.fn<any>();
        global.fetch = globalTrap as any;

        try {
            const response = await request(app).get('/api/lnurlp/alice/callback?amount=100000');

            expect(response.body).toMatchObject({ pr: 'lnbc1' });
            // The global fetch is left as a trap: if the onion path ever goes back
            // through it, the dispatcher is rejected at runtime (#916), so seeing a
            // call here is the regression.
            expect(globalTrap).not.toHaveBeenCalled();
            // A dispatcher is attached only for .onion destinations.
            expect((socksFetchMock.mock.calls[0][1] as any).dispatcher).toBeDefined();
        } finally {
            socksEgress.fetch = realSocksFetch;
        }
    });

    it('does not attach a proxy dispatcher for a clearnet endpoint', async () => {
        const { app } = withEndpoint('https://ln.test/invoice');
        const fetchMock = jest.fn<any>().mockResolvedValue({ ok: true, json: async () => ({ pr: 'lnbc2' }) });
        global.fetch = fetchMock as any;

        await request(app).get('/api/lnurlp/alice/callback?amount=100000');

        expect((fetchMock.mock.calls[0][1] as any).dispatcher).toBeUndefined();
    });
});
