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
        private readonly vault: string,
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

    private readonly asked = new Set<string>();

    // Admits a user: issues them a membership credential, which their wallet
    // accepts, adds them to the list and lets them read the vault.
    async admit(user: string): Promise<string> {
        const credential = await this.keymaster.issueCredential(
            await this.keymaster.bindCredential(user, { schema: this.schema, claims: { member: this.name } }),
        );
        await this.keymaster.addGroupMember(this.members, user);
        await this.keymaster.addVaultMember(this.vault, user);
        return credential;
    }

    // A challenge that asks for the community's membership credential. A
    // wallet answers it with or without one.
    async challenge(): Promise<string> {
        const challenge = await this.keymaster.createChallenge(
            { credentials: [{ schema: this.schema, issuers: [this.did] }] },
            { controller: this.name },
        );
        this.asked.add(challenge);
        return challenge;
    }

    // Signs in whoever answered a challenge of the community's, once. A member
    // is someone who presented the credential and is still on the list.
    async signIn(response: string): Promise<{ did: string, member: boolean }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        if (!verified.responder || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this community');
        }
        const member = verified.match && await this.keymaster.testGroup(this.members, verified.responder);
        return { did: verified.responder, member };
    }

    async share(name: string, text: string): Promise<void> {
        await this.keymaster.addVaultItem(this.vault, name, Buffer.from(text));
    }

    // What a signed-in user may read. The community checks membership itself;
    // the vault's encryption is what keeps everyone else out of the content.
    async read(user: { member: boolean }, name: string): Promise<string> {
        if (!user.member) {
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

    // Ends a membership: revokes the credential and takes the member off the
    // list and the vault. The vault keeps its key (#2361), so content shared
    // after this goes in a new vault for the remaining members.
    async expel(user: string, credential: string): Promise<void> {
        await this.keymaster.revokeCredential(credential);
        await this.keymaster.removeGroupMember(this.members, user);
        await this.keymaster.removeVaultMember(this.vault, user);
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

    const read = (user: { member: boolean }) => club.read(user, 'schedule.txt').catch((error: Error) => `refused (${error.message})`);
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
    // in as a member.
    await club.expel(alice, credential);
    const after = await signIn(alicesWallet);
    log('Alice after leaving, member:', after.member);
    log('Alice reads:', await read(after));
}
