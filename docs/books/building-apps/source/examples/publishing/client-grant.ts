import { attribute, namedGrants } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { MemeplexClient } from '@didcid/memeplex/client';
import type { Book } from '../../../../lib/book.js';
import { anchor } from './node.js';

// A client asks Alice for a grant, publishes a post for her under it, and
// hands the post over to her. Alice then revokes the grant.
export default async function clientGrant({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    const clientsWallet = keymaster;
    const client = await clientsWallet.createId('Example client');
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verdict = async (did: string) => {
        const [versions] = await gatekeeper.resolveVersions([did]) as unknown as ResolvedVersion[][];
        const grants = await gatekeeper.resolveVersions(namedGrants(versions)) as unknown as ResolvedVersion[][];
        const publication = attribute(versions, grants);
        const outcomes = publication.versions.map(version => `${version.type} ${version.outcome}`);
        return [publication.state, ...outcomes].join(', ');
    };
    const failure = async (work: () => Promise<unknown>) => {
        try {
            await work();
            return 'done';
        }
        catch (error) {
            return (error as Error).message;
        }
    };

    // The client asks for posts and replies, on the permitted registries its
    // node supports. The request is an asset the client controls; the link
    // names it, and the client shows it to the user as a link or a QR code.
    const asked = await clientsWallet.memeplexRequestGrant('Example client', { actions: ['memeplex:post', 'memeplex:reply'] });
    log('Link:', asked.link);
    log('Request:', asked.request);

    // Alice's wallet shows her the request and creates the grant when she
    // approves it, on a registry the request lists.
    const grant = await alicesWallet.createGrant(asked.link);
    log('Before the grant is anchored:', await failure(() => clientsWallet.memeplexPublish({ kind: 'post', text: 'Too soon.' }, { grant })));
    await anchor(gatekeeper);

    // The wallet sends nothing back: the client finds the grants that name
    // its request. Anyone who saw the link could make one, so the client
    // checks whose it is.
    const found = await new MemeplexClient({ keymaster: clientsWallet, gatekeeper, identity: client }).findGrants(asked.did);
    for (const { did, grant: read } of found) {
        log('Found:', did === grant, read.status, read.status === 'valid' && read.user === alice ? 'from Alice' : 'from someone else');
    }

    // Under the grant, the post is Alice's and the client holds it.
    const post = await clientsWallet.memeplexPublish({ kind: 'post', text: 'Hello from Alice, through a client.' }, { grant });
    await anchor(gatekeeper);
    const { memeplex } = (await alicesWallet.resolveDID(post)).didDocumentData as { memeplex: Record<string, unknown> };
    log('Author is Alice:', memeplex.author === alice, 'grant:', memeplex.grant === grant);
    log('Post:', await verdict(post));

    // The grant allows posts and replies, so a tag is refused before anything
    // is created.
    log('A tag:', await failure(() => clientsWallet.memeplexPublish({ kind: 'tag', target: post, tag: 'hello' }, { grant })));

    // The client hands the post to Alice, who holds it from then on under her
    // own key and edits it herself.
    await clientsWallet.memeplexHandOver(post);
    await anchor(gatekeeper);
    await alicesWallet.memeplexEdit(post, { kind: 'post', text: 'Hello from Alice, now held by Alice.' });
    await anchor(gatekeeper);
    log('After the handover and her edit:', await verdict(post));

    // Revoking the grant ends it once the deletion is anchored.
    await alicesWallet.revokeGrant(grant);
    await anchor(gatekeeper);
    log('After revoking:', await failure(() => clientsWallet.memeplexPublish({ kind: 'post', text: 'Too late.' }, { grant })));
}
