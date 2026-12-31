import type { Book } from '../book.js';

export default async function findAndFollow({ keymaster, gatekeeper, log }: Book) {
    const alice = await keymaster.createId('Alice');
    await keymaster.mergeData(alice, { name: 'Alice', topics: ['gardening', 'bees'] });

    const bob = await keymaster.createId('Bob');
    await keymaster.mergeData(bob, { name: 'Bob', topics: ['chess'] });

    // The node's query matches public data. `topics[*]` matches any element
    // of the array at didDocumentData.topics.
    const query = { 'topics[*]': { $in: ['gardening'] } };
    const gardeners = await gatekeeper.queryDocs(query);
    log('Gardeners:', gardeners);

    // Text search matches anywhere in the JSON of the public data.
    log('Search for "chess":', await gatekeeper.searchDocs('chess'));

    // Asked without `since`, the changes feed returns no changes, only where
    // the node stands: an epoch and its latest sequence.
    const start = await gatekeeper.listChanges();
    let { epoch, sequence } = start;

    // The view the app keeps: the current data of each gardener.
    const view = new Map<string, unknown>();
    for (const [did, versions] of zip(gardeners, await gatekeeper.resolveVersions(gardeners))) {
        view.set(did, versions[versions.length - 1].didDocumentData);
    }
    log('View:', [...view.keys()]);

    // Bob takes up gardening. Alice adds a topic.
    await keymaster.mergeData(bob, { topics: ['chess', 'gardening'] });
    await keymaster.mergeData(alice, { topics: ['gardening', 'bees', 'compost'] });

    // Follow the feed from the sequence held, a page at a time.
    for (;;) {
        const page = await gatekeeper.listChanges({ since: sequence, limit: 1000 });

        if (page.epoch !== epoch) {
            // The node rebuilt its histories, so the sequences held mean
            // nothing now: read everything again and start over.
            log('New epoch: reading everything again');
            ({ epoch, sequence } = page);
            break;
        }

        const dids = page.changes.map(change => change.did);
        log('Changed since', sequence, ':', dids.length, 'DIDs');

        for (const [did, versions] of zip(dids, await gatekeeper.resolveVersions(dids))) {
            const latest = versions[versions.length - 1];
            const topics = (latest?.didDocumentData as { topics?: string[] } | undefined)?.topics ?? [];

            if (topics.includes('gardening')) view.set(did, latest.didDocumentData);
            else view.delete(did);
        }

        if (page.changes.length) sequence = page.changes[page.changes.length - 1].sequence;
        if (page.changes.length < 1000) break;
    }

    log('View:', Object.fromEntries(view));

    // A version ID alone is enough to read that version: the node finds the
    // DID its operation targets.
    const [aliceVersions] = await gatekeeper.resolveVersions([alice]);
    const second = aliceVersions[1].didDocumentMetadata!.versionId!;
    const version = await gatekeeper.resolveVersionId(second);
    log('Version', version.didDocumentMetadata?.versionSequence, 'of', version.didDocument?.id, ':', version.didDocumentData);
}

function zip<A, B>(as: A[], bs: B[]): [A, B][] {
    return as.map((a, index) => [a, bs[index]]);
}
