import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A shared folder: a vault that its owner fills with files and shares with
// other identities, who read it from their own wallets. Only the owner adds
// files and changes who can read them; a member only reads.
//
// The folder runs on a wallet of its own. It names its identity where
// Keymaster lets it, but removing a member and rotating the key act as the
// wallet's current identity, so that identity must be the folder's.
export class SharedFolder {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly owner: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, owner: string): Promise<SharedFolder> {
        return new SharedFolder(keymaster, owner, await keymaster.createVault({ controller: owner }));
    }

    // Changes to the vault take turns: each reads the vault and writes a new
    // version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Stores a file. Its bytes are encrypted to the vault's key and stored on
    // the node; the vault's item list, also encrypted, names it.
    put(name: string, bytes: Buffer): Promise<void> {
        return this.inTurn(async () => {
            if (this.unfinished) {
                throw new Error('a removal is unfinished: call unshare again first');
            }
            if (!await this.keymaster.addVaultItem(this.did, name, bytes, this.owner)) {
                throw new Error(`could not store ${name}`);
            }
        });
    }

    share(member: string): Promise<void> {
        return this.inTurn(async () => {
            // False for a change the node did not accept, and for the owner.
            if (!await this.keymaster.addVaultMember(this.did, member, this.owner)) {
                throw new Error(`could not share with ${member}`);
            }
        });
    }

    // Stops sharing with several identities at once. Removing a member takes
    // their copy of the key out of the vault's current version, but earlier
    // versions still hold it, so the vault gets a new key afterwards. The
    // rotation stores every file again, so it runs once, after the last
    // removal. Until it succeeds, a removed member can read anything added;
    // after a failure `put` refuses until this is called again and succeeds.
    // Removing someone already removed throws no error; it only writes the
    // member list again.
    private unfinished = false;
    unshare(members: string[]): Promise<void> {
        return this.inTurn(async () => {
            this.unfinished = true;
            // Each returns false for a change the node did not accept (and a
            // removal of the owner), which leaves the removal unfinished too.
            for (const member of members) {
                if (!await this.keymaster.removeVaultMember(this.did, member)) {
                    throw new Error(`could not remove ${member}`);
                }
            }
            if (!await this.keymaster.rotateVaultKey(this.did)) {
                throw new Error('could not rotate the key');
            }
            this.unfinished = false;
        });
    }
}

// What a member sees: each file's name, size and type.
async function listing(wallet: Keymaster, folder: string, options = {}) {
    const items = await wallet.listVaultItems(folder, options);
    return Object.entries(items).map(([name, item]) => ({ name, bytes: item.bytes, type: item.type }));
}

const tryRead = (wallet: Keymaster, folder: string, name: string, options = {}) =>
    wallet.getVaultItem(folder, name, options).then(
        bytes => bytes ? bytes.toString('utf8').slice(0, 40) : 'not in this version',
        (error: Error) => `refused (${error.message})`,
    );

export default async function fileSharing({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Dana');
    const folder = await SharedFolder.create(keymaster, 'Dana');

    const users = new Map<string, { wallet: Keymaster, did: string }>();
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        users.set(name, { wallet, did: await wallet.createId(name) });
    }
    const alice = users.get('Alice')!;
    const bob = users.get('Bob')!;

    for (const { did } of users.values()) {
        await folder.share(did);
    }

    // A short note and a 2 MB survey file. The vault keeps a small file's
    // ciphertext in its own data; every file's ciphertext is also stored on
    // the node, where the vault names it by CID.
    const survey = Buffer.alloc(2 * 1024 * 1024, 'transect 4, plot 12, 31 bees\n');
    await folder.put('notes.txt', Buffer.from('Survey the east meadow first.'));
    await folder.put('survey.csv', survey);

    log('Alice sees:', await listing(alice.wallet, folder.did));
    const read = await alice.wallet.getVaultItem(folder.did, 'survey.csv');
    log('Alice reads the survey, unchanged:', read?.equals(survey));

    // The version before anyone is removed, which Bob may have read.
    const before = Number((await gatekeeper.resolveDID(folder.did)).didDocumentMetadata?.versionSequence);

    // Dana stops sharing with Bob and Carol, with one rotation, and adds a
    // file afterwards.
    await folder.unshare([bob.did, users.get('Carol')!.did]);
    await folder.put('plan.txt', Buffer.from('Move the hives on Friday.'));

    log('Alice reads the new plan:', await tryRead(alice.wallet, folder.did, 'plan.txt'));
    log('Bob reads the new plan:', await tryRead(bob.wallet, folder.did, 'plan.txt'));

    // Bob keeps what was shared with him: the version he could read still
    // opens with his copy of the old key. The new plan is not in it.
    const old = { versionSequence: before };
    log('Bob reads the notes in the old version:', await tryRead(bob.wallet, folder.did, 'notes.txt', old));
    log('Bob looks for the plan in the old version:', await tryRead(bob.wallet, folder.did, 'plan.txt', old));

    // What anyone reading the vault's DID sees: its public key and salt, the
    // encrypted config, members and items, a hash of the item list, and one
    // key copy for the owner and each member. No file names.
    const vault = ((await gatekeeper.resolveDID(folder.did)).didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault on the node:', Object.keys(vault));
    log('Key copies:', Object.keys(vault.keys as object).length);
    log('Names visible in the vault:', ['notes.txt', 'survey.csv', 'plan.txt'].filter(name => JSON.stringify(vault).includes(name)));
}
