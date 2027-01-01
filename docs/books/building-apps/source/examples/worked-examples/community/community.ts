import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A community that admits members with a credential it issues. Members sign
// in with the credential, read the vault the community shares with them, and
// receive its announcements by dmail. Anyone else can sign in too, and reads
// nothing.
//
// The community runs on a wallet of its own, and names its identity in every
// challenge it creates and checks, so nothing depends on which identity the
// wallet has selected.
export class Community {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
        private readonly schema: string,
        private readonly members: string,
        readonly vaultDid: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Community> {
        const did = await keymaster.createId(name);
        // The kind of credential the community issues.
        const schema = await keymaster.createSchema({
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { member: { type: 'string' } },
            required: ['member'],
        }, { controller: name });
        // A public list of members, and a vault only they and the community read.
        const members = await keymaster.createGroup(`${name} members`, { controller: name });
        const vault = await keymaster.createVault({ controller: name });
        return new Community(keymaster, name, did, schema, members, vault);
    }

    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();

    // Who each session token belongs to, until it expires. A request carries
    // only the token; the community looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();

    // The credential issued to each member, which ending the membership revokes.
    private readonly credentials = new Map<string, string>();

    // Admitting, sharing and expelling take turns: each reads the vault and
    // writes a new version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Members whose expulsion is unfinished. Until it succeeds, a removed
    // member may still read what is shared, so sharing waits for it.
    private readonly leaving = new Set<string>();

    // Admits a user: issues them a membership credential, which their wallet
    // accepts, adds them to the list and lets them read the vault. Each step
    // checks that the node accepted it. After a failure, calling admit again
    // continues from where it stopped, with the same credential.
    admit(user: string): Promise<string> {
        return this.inTurn(async () => {
            if (this.leaving.has(user)) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            // One credential per member, so revoking it ends the membership.
            let credential = this.credentials.get(user);
            if (!credential) {
                credential = await this.keymaster.issueCredential(
                    await this.keymaster.bindCredential(user, { schema: this.schema, claims: { member: this.name }, identity: this.name }),
                    { controller: this.name },
                );
                this.credentials.set(user, credential);
            }
            if (!await this.keymaster.addGroupMember(this.members, user)) {
                throw new Error('could not add them to the list');
            }
            if (!await this.keymaster.addVaultMember(this.vaultDid, user, this.name)) {
                throw new Error('could not add them to the vault');
            }
            return credential;
        });
    }

    // A challenge that asks for the community's membership credential. A
    // wallet answers it with or without one.
    // It comes with a secret for whoever asked for it, which a web app keeps
    // in the browser as a cookie: the response is an asset on the node, so
    // anyone can read its DID, and only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge(
            { credentials: [{ schema: this.schema, issuers: [this.did] }] },
            { controller: this.name, validUntil: new Date(expires).toISOString() },
        );
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the community's, once, if the
    // request carries the secret given with it, and returns a session token
    // for them. A member is someone who presented the credential and is still
    // on the list; reads check the list again.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string, member: boolean }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this community');
        }
        const member = verified.match && await this.keymaster.testGroup(this.members, verified.responder);
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder, member };
    }

    async share(name: string, text: string): Promise<void> {
        await this.inTurn(async () => {
            if (this.leaving.size > 0) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            if (!await this.keymaster.addVaultItem(this.vaultDid, name, Buffer.from(text), this.name)) {
                throw new Error('could not share it');
            }
        });
    }

    // What a signed-in user may read. The community checks the list at each
    // read, so ending a membership also ends the sessions already signed in;
    // the vault's encryption is what keeps everyone else out of the content.
    async read(token: string, name: string): Promise<string> {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now() || !await this.keymaster.testGroup(this.members, session.did)) {
            throw new Error('members only');
        }
        const item = await this.keymaster.getVaultItem(this.vaultDid, name, undefined, this.name);
        return item ? item.toString() : 'no such item';
    }

    // Sends a dmail to every member on the list. It reads the list in turn,
    // so it does not send to someone being expelled.
    async announce(subject: string, body: string): Promise<void> {
        await this.inTurn(async () => {
            const { members } = (await this.keymaster.getGroup(this.members))!;
            const to = members.filter(member => !this.leaving.has(member));
            await this.keymaster.sendDmail(await this.keymaster.createDmail({ to, subject, body }, { controller: this.name }), { identity: this.name });
        });
    }

    // Ends a membership. The community removes the member from the vault and
    // gives the vault a new key, which the member does not get, so they
    // cannot read what is shared afterwards. Then it takes them off the list
    // and revokes their credential. Each step checks that the node accepted
    // it; after a failure the expulsion is unfinished, sharing refuses, and
    // calling expel again repeats the steps, which are safe to repeat. The
    // credential is forgotten last, so a retry can still revoke it.
    expel(user: string): Promise<void> {
        return this.inTurn(async () => {
            const credential = this.credentials.get(user);
            if (!credential) {
                throw new Error('not a member');
            }
            this.leaving.add(user);
            if (!await this.keymaster.removeVaultMember(this.vaultDid, user)) {
                throw new Error('could not remove them from the vault');
            }
            if (!await this.keymaster.rotateVaultKey(this.vaultDid)) {
                throw new Error('could not rotate the vault key');
            }
            if (!await this.keymaster.removeGroupMember(this.members, user)) {
                throw new Error('could not take them off the list');
            }
            if (!await this.keymaster.revokeCredential(credential)) {
                throw new Error('could not revoke the credential');
            }
            this.credentials.delete(user);
            this.leaving.delete(user);
        });
    }
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function community({ keymaster, newKeymaster, log }: Book) {
    const club = await Community.create(keymaster, 'Garden Club');
    await club.share('schedule.txt', 'Seed swap on Saturday at ten.');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Alice joins: the community issues her credential and her wallet accepts it.
    const credential = await club.admit(alice);
    log('Alice accepts her credential:', await alicesWallet.acceptCredential(credential));

    // Each signs in by answering a challenge from their own wallet.
    const signIn = async (wallet: Keymaster) => {
        const { challenge, secret } = await club.challenge();
        return club.signIn(await wallet.createResponse(challenge), secret);
    };
    const aliceIn = await signIn(alicesWallet);
    const bobIn = await signIn(bobsWallet);
    log('Alice signs in:', aliceIn.did === alice, 'member:', aliceIn.member);
    log('Bob signs in:', bobIn.did === bob, 'member:', bobIn.member);

    const read = (user: { token: string }, name = 'schedule.txt') => club.read(user.token, name).catch((error: Error) => `refused (${error.message})`);
    log('Alice reads:', await read(aliceIn));
    log('Bob reads:', await read(bobIn));

    // Bob cannot get round the app by reading the vault from the node either.
    const direct = await bobsWallet.getVaultItem(club.vaultDid, 'schedule.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Bob reads the vault directly:', direct);

    // An answer is used once, and only with the secret given to whoever asked
    // for the challenge. Its DID is public on the node, so a stranger who
    // finds it can submit it, but not the secret.
    const { challenge, secret } = await club.challenge();
    const response = await alicesWallet.createResponse(challenge);
    log('A stranger submits her answer:', await club.signIn(response, 'guessed').then(() => 'signed in', (error: Error) => error.message));
    await club.signIn(response, secret);
    log('The same answer again:', await club.signIn(response, secret).then(() => 'signed in', (error: Error) => error.message));

    // Announcements go to the members by dmail.
    await club.announce('Seed swap', 'Bring your spare seeds on Saturday.');
    for (const [name, wallet] of [['Alice', alicesWallet], ['Bob', bobsWallet]] as const) {
        await wallet.refreshNotices();
        const subjects = Object.values(await wallet.listDmail()).map(item => item.message.subject);
        log(`${name} received:`, subjects);
    }

    // When Alice leaves, her credential is revoked, so it no longer signs her
    // in as a member, and the session she already had reads nothing either.
    await club.expel(alice);
    const after = await signIn(alicesWallet);
    log('Alice after leaving, member:', after.member);
    log('Alice reads in her old session:', await read(aliceIn));

    // What the community shares now is encrypted to the vault's new key,
    // which her wallet does not have.
    await club.share('minutes.txt', 'Next swap in March.');
    const leaked = await alicesWallet.getVaultItem(club.vaultDid, 'minutes.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Alice reads the vault directly:', leaked);
}
