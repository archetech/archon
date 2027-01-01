import type { Book } from '../../../../lib/book.js';

// What anyone can write to a node, and what it does and does not prove.
export default async function claims({ keymaster, newKeymaster, log }: Book) {
    await keymaster.createId('Example app');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const mallorysWallet = await newKeymaster();
    const mallory = await mallorysWallet.createId('Mallory');

    // Mallory writes Alice's name on her own DID. Anyone can write anything
    // on a DID they control, so the name is Mallory's claim about herself.
    await mallorysWallet.mergeData(mallory, { name: 'Alice' });
    const data = (await keymaster.resolveDID(mallory)).didDocumentData as { name?: string };
    log('Name on the DID:', data.name, '| DID is Alice:', mallory === alice);

    // Mallory lists Alice in a group of hers. A group is its owner's list:
    // Alice agreed to nothing.
    const group = await mallorysWallet.createGroup('Friends of Mallory');
    await mallorysWallet.addGroupMember(group, alice);
    log('Alice is in the group:', await keymaster.testGroup(group, alice));

    // Mallory answers the app's challenge and transfers her response to
    // Alice, so that Alice now controls it.
    const challenge = await keymaster.createChallenge();
    const response = await mallorysWallet.createResponse(challenge);
    await mallorysWallet.transferAsset(response, alice);
    log('Response controlled by Alice:', (await keymaster.resolveDID(response)).didDocument?.controller === alice);

    // Controlling an asset says nothing about who made it. The response is no
    // longer at its first version, so it has no responder and does not match.
    const verified = await keymaster.verifyResponse(response);
    log('Match:', verified.match, '| Responder:', verified.responder ?? 'none');
}
