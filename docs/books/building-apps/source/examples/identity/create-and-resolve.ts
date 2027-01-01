import type { Book } from '../../../../lib/book.js';

export default async function createAndResolve({ keymaster, log }: Book) {
    // Without a registry, the identity is created on the Keymaster's default
    // registry, hyperswarm.
    const did = await keymaster.createId('Alice');
    log('Created', did);

    const doc = await keymaster.resolveDID(did);
    log('Document:', doc.didDocument);
    log('Registration:', doc.didDocumentRegistration);
    log('Version', doc.didDocumentMetadata?.versionSequence, 'confirmed:', doc.didDocumentMetadata?.confirmed);

    // Public data is stored on the DID itself. mergeData keeps what is
    // already there and adds the members given.
    await keymaster.mergeData(did, { name: 'Alice', topics: ['gardening'] });

    const updated = await keymaster.resolveDID(did);
    log('Version', updated.didDocumentMetadata?.versionSequence, 'data:', updated.didDocumentData);

    // An earlier version is still there to read.
    const first = await keymaster.resolveDID(did, { versionSequence: 1 });
    log('Version 1 data:', first.didDocumentData);

    // And so is the version that was current at a given time.
    const created = first.didDocumentMetadata!.created!;
    const atCreation = await keymaster.resolveDID(did, { versionTime: created });
    log('At', created, 'the version was', atCreation.didDocumentMetadata?.versionSequence);
}
