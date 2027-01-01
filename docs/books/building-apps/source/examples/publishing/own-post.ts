import { attribute } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import type { Book } from '../../../../lib/book.js';
import { REGISTRY, anchor } from './node.js';

// Alice publishes an article under her own key, edits it and withdraws it,
// and checks after each step what the Memeplex verifier makes of it.
export default async function ownPost({ keymaster, gatekeeper, log }: Book) {
    const alice = await keymaster.createId('Alice');

    // The verifier reads every version of the object as the node resolves
    // them. An object published under its author's key names no grant, so
    // there are no grants to read.
    const verdict = async (did: string) => {
        const [versions] = await gatekeeper.resolveVersions([did]);
        const publication = attribute(versions as unknown as ResolvedVersion[], []);
        const outcomes = publication.versions.map(version => `${version.type} ${version.outcome}`);
        return [publication.state, ...outcomes].join(', ');
    };

    // An article is a post with a title. Its Markdown body is stored on the
    // node, and the object refers to it by CID.
    const article = await keymaster.memeplexPublish(
        { kind: 'post', title: 'Notes on anchoring', summary: 'Why a publication waits for its block.' },
        { registry: REGISTRY, body: '# Notes on anchoring\n\nA version counts once its block is found.\n' },
    );
    const { memeplex } = (await keymaster.resolveDID(article)).didDocumentData as { memeplex: Record<string, unknown> };
    log('Published:', memeplex);
    log('Author is Alice:', memeplex.author === alice);
    log('Before its block:', await verdict(article));

    await anchor(gatekeeper);
    log('Anchored:', await verdict(article));

    // An edit replaces every field of the object, so it states them all.
    await keymaster.memeplexEdit(article,
        { kind: 'post', title: 'Notes on anchoring, revised', summary: 'Why a publication waits for its block.' },
        { body: '# Notes on anchoring\n\nA version counts once its block is found, and not before.\n' });
    log('Edited:', await verdict(article));
    await anchor(gatekeeper);
    log('Edit anchored:', await verdict(article));

    // Withdrawing deletes the asset. Earlier versions stay readable, and the
    // publication is a tombstone.
    await keymaster.memeplexWithdraw(article);
    await anchor(gatekeeper);
    log('Withdrawn:', await verdict(article));

    // Only the mainnets Memeplex permits are accepted.
    try {
        await keymaster.memeplexPublish({ kind: 'post', text: 'Hello.' }, { registry: 'hyperswarm' });
    }
    catch (error) {
        log('On hyperswarm:', (error as Error).message);
    }
}
