import type { Book } from '../../../../lib/book.js';

export default async function findAndFollow({ keymaster, gatekeeper, log }: Book) {
    const alice = await keymaster.createId('Alice');
    await keymaster.mergeData(alice, { name: 'Alice', topics: ['gardening', 'bees'] });

    const bob = await keymaster.createId('Bob');
    await keymaster.mergeData(bob, { name: 'Bob', topics: ['chess'] });

    // The node's query matches public data. `topics[*]` matches any element
    // of the array at didDocumentData.topics.
    const query = { 'topics[*]': { $in: ['gardening'] } };
    log('Gardeners:', await gatekeeper.queryDocs(query));

    // Text search matches anywhere in the JSON of the public data.
    log('Search for "chess":', await gatekeeper.searchDocs('chess'));

    // The view the app keeps: the current data of each gardener.
    const view = new Map<string, unknown>();
    // Public data is any JSON its controller chose, so check its shape.
    const gardens = (data: unknown) => {
        const topics = (data as { topics?: unknown } | undefined)?.topics;
        return Array.isArray(topics) && topics.includes('gardening');
    };
    const apply = async (dids: string[]) => {
        for (const [did, versions] of zip(dids, await gatekeeper.resolveVersions(dids))) {
            // A DID with no history (removed meanwhile) is absent from the view.
            const data = versions.at(-1)?.didDocumentData;
            if (gardens(data)) view.set(did, data);
            else view.delete(did);
        }
    };

    // Reading everything: where the node stands first, then the query, so a
    // DID that changes in between is also in the feed after that sequence.
    // Asked without `since`, the changes feed returns only an epoch and its
    // latest sequence.
    const sync = async () => {
        const start = await gatekeeper.listChanges();
        view.clear();
        await apply(await gatekeeper.queryDocs(query));
        return start;
    };
    let { epoch, sequence } = await sync();
    log('View:', [...view.keys()]);

    // Bob takes up gardening. Alice adds a topic.
    await keymaster.mergeData(bob, { topics: ['chess', 'gardening'] });
    await keymaster.mergeData(alice, { topics: ['gardening', 'bees', 'compost'] });

    // Follow the feed from the sequence held, a page at a time.
    for (;;) {
        const page = await gatekeeper.listChanges({ since: sequence, limit: 1000 });

        if (page.epoch !== epoch) {
            // The node rebuilt its histories, so the sequences held mean
            // nothing now: read everything again and follow from there.
            log('New epoch: reading everything again');
            ({ epoch, sequence } = await sync());
            continue;
        }

        const dids = page.changes.map(change => change.did);
        log('Changed since', sequence, ':', dids.length, 'DIDs');
        await apply(dids);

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
