import type { Book } from '../../../../lib/book.js';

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

    // Removing Alice takes her copy of the key out of the current version;
    // rotating gives the vault a new key, which only the club and the
    // remaining members receive.
    const before = await club.resolveDID(vault);
    await club.removeGroupMember(members, alice);
    await club.removeVaultMember(vault, alice);
    await club.rotateVaultKey(vault);
    await club.addVaultItem(vault, 'minutes.txt', Buffer.from('Next swap in March.'));
    log('Alice reads after removal:', await read(alicesWallet));

    const after = (await club.resolveDID(vault)).didDocumentData as { vault: Record<string, unknown> };
    const oldVault = (before.didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault has a new key:', JSON.stringify(after.vault.publicJwk) !== JSON.stringify(oldVault.publicJwk));

    // An earlier version still holds her copy of the old key, which opens
    // what the vault held then and nothing added since.
    const versionSequence = Number(before.didDocumentMetadata!.versionSequence);
    const items = await alicesWallet.listVaultItems(vault, { versionSequence });
    log('Alice lists the version before her removal:', Object.keys(items));
}
