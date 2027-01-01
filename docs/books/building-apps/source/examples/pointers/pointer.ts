import type { Book } from '../../../../lib/book.js';

// A publisher keeps one DID that names its app's latest release. The DID
// never changes; each release is a new version of it, signed by the
// publisher, and anyone who has the DID reads it from any node that has it.
export default async function pointer({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Publisher');

    // An asset holds whatever JSON its controller gives it.
    const release = await keymaster.createAsset({ version: '1.0.0', notes: 'First release.' }, { alias: 'release' });

    // Each change is an update that the controller signs. mergeData changes
    // the members it names and keeps the others.
    await keymaster.mergeData('release', { version: '1.1.0', notes: 'Faster sync.' });
    const second = await keymaster.resolveDID(release);
    const between = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 10));
    await keymaster.mergeData('release', { version: '1.2.0', notes: 'Offline mode.' });

    // A reader needs only the DID and a node. It reads the latest version,
    // or any earlier one.
    const reader = await newKeymaster();
    const latest = await reader.resolveDID(release);
    log('Latest:', latest.didDocumentData, 'version', latest.didDocumentMetadata?.versionSequence, 'confirmed:', latest.didDocumentMetadata?.confirmed);
    log('First:', (await reader.resolveDID(release, { versionSequence: 1 })).didDocumentData);
    log('Before the third:', (await reader.resolveDID(release, { versionTime: between })).didDocumentData);
    log('By its version ID:', (await reader.resolveDID(release, { versionId: second.didDocumentMetadata?.versionId })).didDocumentData);

    // The whole history, oldest first, as the node resolves each version.
    const [history] = await gatekeeper.resolveVersions([release]);
    log('History:', history.map(version => (version.didDocumentData as { version: string }).version));

    // Only the controller can sign an update. The reader's wallet holds no
    // identity that controls the release, so it cannot sign one.
    try {
        await reader.mergeData(release, { version: '9.9.9' });
    } catch (error) {
        log('The reader changes it:', (error as Error).message);
    }

    // And a node accepts an update only with a valid signature of the
    // controller over exactly what it contains. Here the publisher's last
    // update is altered after it was signed, to follow the latest version
    // with other data, and refused.
    const [events] = await gatekeeper.exportDIDs([release]);
    const signed = events.at(-1)!.operation;
    const altered = { ...signed, previd: latest.didDocumentMetadata?.versionId, doc: { didDocumentData: { version: '9.9.9', notes: 'Not from the publisher.' } } };
    try {
        log('An altered update accepted:', await gatekeeper.updateDID(altered));
    } catch (error) {
        log('An altered update:', (error as Error).message);
    }
    log('Still:', (await reader.resolveDID(release)).didDocumentData);
}
