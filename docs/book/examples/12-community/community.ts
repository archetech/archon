import { randomBytes } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../book.js';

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
        private vault: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Community> {
        const did = await keymaster.createId(name);
        // The kind of credential the community issues.
        const schema = await keymaster.createSchema({
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { member: { type: 'string' } },
            required: ['member'],
        });
        // A public list of members, and a vault only they and the community read.
        const members = await keymaster.createGroup(`${name} members`);
        const vault = await keymaster.createVault();
        return new Community(keymaster, name, did, schema, members, vault);
    }

    // Challenges not answered yet, each with when it expires; the expired
    // ones are dropped whenever a challenge is added.
    private readonly asked = new Map<string, number>();

    // Who each session token belongs to, until it expires. A request carries
    // only the token; the community looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();

    // The credential issued to each member, which ending the membership revokes.
    private readonly credentials = new Map<string, string>();

    // Admitting, sharing and expelling take turns, so none of them works on a
    // vault that another is replacing.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Admits a user: issues them a membership credential, which their wallet
    // accepts, adds them to the list and lets them read the vault.
    admit(user: string): Promise<string> {
        return this.inTurn(async () => {
            // One credential per member, so revoking it ends the membership.
            if (await this.keymaster.testGroup(this.members, user)) {
                throw new Error('already a member');
            }
            const credential = await this.keymaster.issueCredential(
                await this.keymaster.bindCredential(user, { schema: this.schema, claims: { member: this.name } }),
            );
            await this.keymaster.addGroupMember(this.members, user);
            await this.keymaster.addVaultMember(this.vault, user);
            this.credentials.set(user, credential);
            return credential;
        });
    }

    // A challenge that asks for the community's membership credential. A
    // wallet answers it with or without one.
    async challenge(): Promise<string> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge(
            { credentials: [{ schema: this.schema, issuers: [this.did] }] },
            { controller: this.name, validUntil: new Date(expires).toISOString() },
        );
        for (const [pending, until] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        this.asked.set(challenge, expires);
        return challenge;
    }

    // Signs in whoever answered a challenge of the community's, once, and
    // returns a session token for them. A member is someone who presented the
    // credential and is still on the list; reads check the list again.
    async signIn(response: string): Promise<{ token: string, did: string, member: boolean }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        if (!verified.responder || (this.asked.get(verified.challenge) ?? 0) <= Date.now() || !this.asked.delete(verified.challenge)) {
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
        await this.inTurn(() => this.keymaster.addVaultItem(this.vault, name, Buffer.from(text)));
    }

    // What a signed-in user may read. The community checks the list at each
    // read, so ending a membership also ends the sessions already signed in;
    // the vault's encryption is what keeps everyone else out of the content.
    async read(token: string, name: string): Promise<string> {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now() || !await this.keymaster.testGroup(this.members, session.did)) {
            throw new Error('members only');
        }
        const item = await this.keymaster.getVaultItem(this.vault, name);
        return item ? item.toString() : 'no such item';
    }

    // Sends a dmail to every member on the list.
    async announce(subject: string, body: string): Promise<void> {
        const { members } = (await this.keymaster.getGroup(this.members))!;
        await this.keymaster.sendDmail(await this.keymaster.createDmail({ to: members, subject, body }));
    }

    // Ends a membership. Removing a member from a vault keeps the vault's
    // key (#2361), and a former member may have kept it, so the community
    // first moves to a new vault with the other members and the items shared
    // so far, and only then takes the member off the list and revokes their
    // credential. If any step fails, the expulsion fails; until the move has
    // finished, nothing is taken off the list, and the old vault stays the
    // members' vault, with nothing shared there that the member could not
    // already read.
    expel(user: string): Promise<void> {
        return this.inTurn(async () => {
            const credential = this.credentials.get(user);
            if (!credential) {
                throw new Error('not a member');
            }
            const vault = await this.keymaster.createVault();
            for (const member of (await this.keymaster.getGroup(this.members))!.members) {
                if (member !== user) {
                    await this.keymaster.addVaultMember(vault, member);
                }
            }
            for (const name of Object.keys(await this.keymaster.listVaultItems(this.vault))) {
                await this.keymaster.addVaultItem(vault, name, (await this.keymaster.getVaultItem(this.vault, name))!);
            }
            this.vault = vault;
            await this.keymaster.removeGroupMember(this.members, user);
            await this.keymaster.revokeCredential(credential);
            this.credentials.delete(user);
        });
    }

    get vaultDid(): string {
        return this.vault;
    }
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
    const signIn = async (wallet: Keymaster) => club.signIn(await wallet.createResponse(await club.challenge()));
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

    // An answer is used once.
    const challenge = await club.challenge();
    const response = await alicesWallet.createResponse(challenge);
    await club.signIn(response);
    log('The same answer again:', await club.signIn(response).then(() => 'signed in', (error: Error) => error.message));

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

    // What the community shares now is in the new vault, which her wallet
    // cannot open.
    await club.share('minutes.txt', 'Next swap in March.');
    const leaked = await alicesWallet.getVaultItem(club.vaultDid, 'minutes.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Alice reads the new vault directly:', leaked);
}
