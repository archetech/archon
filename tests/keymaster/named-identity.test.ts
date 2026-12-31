import Gatekeeper from '@didcid/gatekeeper';
import Keymaster, { DmailTags, NoticeTags } from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import { jest } from '@jest/globals';

// A service that shares a Keymaster names the identity it acts as in each
// call, and the identity that is current for the wallet's other callers stays
// as it was (#2376).

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let keymaster: Keymaster;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    if (ipfs) {
        await ipfs.stop();
    }
});

beforeEach(async () => {
    const db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    keymaster = new Keymaster({ gatekeeper, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'passphrase' });
    await keymaster.loadOrCreateWallet();
    jest.restoreAllMocks();
});

const INVALID = ['', 7, {}, ['Herald']];

describe('credentials as a named identity', () => {
    it('binds, issues, reads, updates and revokes as the identity named', async () => {
        const herald = await keymaster.createId('Herald');
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Other');

        const bound = await keymaster.bindCredential(bob, { claims: { name: 'bob@example.org' }, identity: 'Herald' });
        expect(bound.issuer).toBe(herald);

        const did = await keymaster.issueCredential(bound, { controller: 'Herald' });
        expect((await keymaster.resolveDID(did)).didDocument?.controller).toBe(herald);

        const vc = await keymaster.getCredential(did, { identity: 'Herald' });
        expect(vc?.issuer).toBe(herald);
        expect(vc?.id).toBe(did);
        await expect(keymaster.getCredential(did)).rejects.toThrow();

        vc!.credentialSubject!.name = 'robert@example.org';
        expect(await keymaster.updateCredential(did, vc!, { identity: 'Herald' })).toBe(true);
        expect((await keymaster.getCredential(did, { identity: 'Bob' }))?.credentialSubject?.name).toBe('robert@example.org');
        expect(await keymaster.verifyProof((await keymaster.getCredential(did, { identity: 'Herald' }))!)).toBe(true);

        expect(await keymaster.revokeCredential(did)).toBe(true);
        expect(await keymaster.getCurrentId()).toBe('Other');
    });

    it('issues with a schema and subject as the identity named', async () => {
        const herald = await keymaster.createId('Herald');
        const bob = await keymaster.createId('Bob');
        const schema = await keymaster.createSchema();
        await keymaster.createId('Other');

        const did = await keymaster.issueCredential({}, { controller: 'Herald', schema, subject: bob });
        expect((await keymaster.getCredential(did, { identity: 'Herald' }))?.issuer).toBe(herald);
        expect(await keymaster.getCurrentId()).toBe('Other');
    });

    it('refuses to issue a credential whose issuer is not the identity named', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Herald');
        await keymaster.createId('Other');

        const bound = await keymaster.bindCredential(bob, { claims: { name: 'bob' } });
        await expect(keymaster.issueCredential(bound, { controller: 'Herald' })).rejects.toThrow('Invalid parameter: credential.issuer');
    });

    it('refuses an identity that is not a non-empty string', async () => {
        const bob = await keymaster.createId('Bob');
        const bound = await keymaster.bindCredential(bob, { claims: { name: 'bob' } });
        const did = await keymaster.issueCredential(bound);
        const vc = (await keymaster.getCredential(did))!;

        for (const identity of INVALID) {
            await expect(keymaster.bindCredential(bob, { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.getCredential(did, { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.updateCredential(did, vc, { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.issueCredential(bound, { controller: identity } as any)).rejects.toThrow('Invalid parameter: controller');
        }
    });
});

describe('dmail as a named identity', () => {
    it('sends, receives and files dmail as the identities named', async () => {
        const herald = await keymaster.createId('Herald');
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Other');

        const did = await keymaster.createDmail(
            { to: [bob], cc: [], subject: 'From email', body: 'Hello Bob' },
            { registry: 'hyperswarm', controller: 'Herald' },
        );
        expect((await keymaster.resolveDID(did)).didDocument?.controller).toBe(herald);

        expect(await keymaster.addDmailAttachment(did, 'note.txt', Buffer.from('attached'), { identity: 'Herald' })).toBe(true);
        const notice = await keymaster.sendDmail(did, { identity: 'Herald' });
        expect(notice).toBeTruthy();
        expect((await keymaster.resolveDID(notice!)).didDocument?.controller).toBe(herald);

        const sent = await keymaster.listDmail({ identity: 'Herald' });
        expect(sent[did].tags).toEqual([DmailTags.SENT]);
        expect(Object.keys(sent[did].attachments)).toEqual(['note.txt']);
        expect(await keymaster.listDmail()).toEqual({});

        expect(await keymaster.refreshNotices({ identity: 'Bob' })).toBe(true);
        const wallet = await keymaster.loadWallet();
        expect(wallet.ids['Bob'].notices?.[notice!]?.tags).toEqual([NoticeTags.DMAIL]);
        expect(wallet.ids['Other'].notices).toBeUndefined();

        const inbox = await keymaster.listDmail({ identity: 'Bob' });
        expect(inbox[did].tags).toEqual([DmailTags.INBOX, DmailTags.UNREAD]);
        expect(inbox[did].message.body).toBe('Hello Bob');

        expect(await keymaster.fileDmail(did, [DmailTags.INBOX], { identity: 'Bob' })).toBe(true);
        expect((await keymaster.listDmail({ identity: 'Bob' }))[did].tags).toEqual([DmailTags.INBOX]);

        expect(await keymaster.getCurrentId()).toBe('Other');
    });

    it('imports a ballot for the poll owner named', async () => {
        await keymaster.createId('Owner');
        const voter = await keymaster.createId('Voter');

        await keymaster.setCurrentId('Owner');
        const template = await keymaster.pollTemplate();
        const poll = await keymaster.createPoll(template);
        await keymaster.addPollVoter(poll, voter);

        await keymaster.setCurrentId('Voter');
        const ballot = await keymaster.votePoll(poll, 1);
        await keymaster.sendBallot(ballot, poll);

        await keymaster.createId('Other');
        expect(await keymaster.refreshNotices({ identity: 'Owner' })).toBe(true);

        const wallet = await keymaster.loadWallet();
        const tags = Object.values(wallet.ids['Owner'].notices ?? {}).map(notice => notice.tags);
        expect(tags).toEqual([[NoticeTags.BALLOT]]);
        expect(await keymaster.getCurrentId()).toBe('Other');
    });

    it('refuses an identity that is not a non-empty string', async () => {
        const bob = await keymaster.createId('Bob');
        await keymaster.createId('Herald');
        const did = await keymaster.createDmail({ to: [bob], cc: [], subject: 'subject', body: 'body' });

        for (const identity of INVALID) {
            await expect(keymaster.createDmail({ to: [bob], cc: [], subject: 's', body: 'b' }, { controller: identity } as any)).rejects.toThrow('Invalid parameter: controller');
            await expect(keymaster.addDmailAttachment(did, 'a.txt', Buffer.from('a'), { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.sendDmail(did, { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.listDmail({ identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.fileDmail(did, ['inbox'], { identity } as any)).rejects.toThrow('Invalid parameter: identity');
            await expect(keymaster.refreshNotices({ identity } as any)).rejects.toThrow('Invalid parameter: identity');
        }
    });
});
