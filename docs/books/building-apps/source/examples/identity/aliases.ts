import type { Book } from '../../../../lib/book.js';

export default async function aliases({ keymaster, newKeymaster, log }: Book) {
    // Bob is another user, with a wallet of his own.
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // In Alice's wallet, a name for Bob's DID. Names are local to the wallet.
    await keymaster.createId('Alice');
    await keymaster.addAlias('bob', bob);
    log('Aliases:', await keymaster.listAliases());

    // A name can be used wherever a DID is accepted.
    const doc = await keymaster.resolveDID('bob');
    log('bob is', doc.didDocument?.id);

    // A name may not contain a slash or be only dots, because a name is used
    // in the path of a request.
    for (const name of ['friends/bob', '..']) {
        try {
            await keymaster.addAlias(name, bob);
        }
        catch (error) {
            log(`${name}:`, (error as Error).message);
        }
    }

    await keymaster.removeAlias('bob');
    log('Aliases:', await keymaster.listAliases());

    // One wallet can hold several identities. The last one created is the
    // current one, which acts when no identity is named.
    await keymaster.createId('Alice at work');
    log('Identities:', await keymaster.listIds(), 'current:', await keymaster.getCurrentId());

    await keymaster.setCurrentId('Alice');
    log('Current:', await keymaster.getCurrentId());
}
