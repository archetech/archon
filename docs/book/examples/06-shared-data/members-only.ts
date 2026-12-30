import type { Book } from '../book.js';

// A club keeps a list of its members in a group and shares a vault with them.
export default async function membersOnly({ keymaster, newKeymaster, log }: Book) {
    const club = keymaster;
    await club.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // A group is a public list of DIDs, which only its owner changes.
    const members = await club.createGroup('Members');
    await club.addGroupMember(members, alice);
    log('Alice is a member:', await club.testGroup(members, alice));
    log('Bob is a member:', await club.testGroup(members, bob));
    log('Anyone can read the group:', await bobsWallet.getGroup(members));

    // A vault's members are identities, not groups, so the club adds each
    // member of the group.
    const vault = await club.createVault();
    for (const member of (await club.getGroup(members))!.members) {
        await club.addVaultMember(vault, member);
    }
    await club.addVaultItem(vault, 'schedule.txt', Buffer.from('Seed swap on Saturday at ten.'));

    const read = async (wallet: typeof club) => {
        try {
            const item = await wallet.getVaultItem(vault, 'schedule.txt');
            return item ? item.toString() : 'no such item';
        }
        catch (error) {
            return `refused (${(error as Error).message})`;
        }
    };
    log('Alice reads:', await read(alicesWallet));
    log('Bob reads:', await read(bobsWallet));

    // What the node holds is ciphertext, the vault's public key, a salt, and
    // one encrypted copy of the vault's key for each member.
    const stored = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    log('What the node stores:', Object.keys(stored.vault).sort());
    log('Member keys:', Object.keys(stored.vault.keys as object).length);

    // Removing Alice takes her copy of the key out of the vault's current
    // version.
    await club.removeGroupMember(members, alice);
    await club.removeVaultMember(vault, alice);
    log('Alice reads after removal:', await read(alicesWallet));
}
