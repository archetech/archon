import CipherNode from '@didcid/cipher/node';
import type { Book } from '../../../../lib/book.js';

// Two identities get Nostr keys, publish them on their DIDs, sign an event
// and exchange a NIP-44 message.
export default async function nostr({ keymaster, newKeymaster, log }: Book) {
    const alice = await keymaster.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Each derives a Nostr key from its recovery phrase, apart from its
    // identity's signing key, and publishes the public half on its DID.
    const alicesKeys = await keymaster.addNostr();
    const bobsKeys = await bobsWallet.addNostr();
    log('Alice on Nostr:', alicesKeys.npub);

    // Anyone who resolves the DID reads the key there.
    const published = (await bobsWallet.resolveDID(alice)).didDocumentData as { nostr?: unknown };
    log('Published on her DID:', published.nostr);

    // Alice signs a Nostr event (kind 1, a short note) as her current identity.
    const event = await keymaster.signNostrEvent({
        created_at: 1767225600,
        kind: 1,
        tags: [],
        content: 'Hello from an Archon identity',
    });
    log('Signed by her key:', event.pubkey === alicesKeys.pubkey);

    // Any Nostr client checks it the same way: the event's ID is the SHA-256
    // of its serialized fields, signed with BIP-340 Schnorr.
    const cipher = new CipherNode();
    const id = cipher.hashMessage(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]));
    log('ID matches:', id === event.id, 'signature valid:', cipher.verifySchnorr(id, event.sig!, event.pubkey!));

    // NIP-44 encrypts between two Nostr keys. Alice encrypts to the key Bob
    // published, and Bob decrypts with hers.
    const bobsKey = ((await keymaster.resolveDID(bob)).didDocumentData as { nostr: { pubkey: string } }).nostr.pubkey;
    const ciphertext = await keymaster.nip44Encrypt(bobsKey, 'Meet at the seed library');
    log('Bob reads:', await bobsWallet.nip44Decrypt(alicesKeys.pubkey, ciphertext));
    log('Bob used the key he published:', bobsKey === bobsKeys.pubkey);
}
