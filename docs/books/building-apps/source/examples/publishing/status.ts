import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { IndexerClient } from '@didcid/memeplex/client';
import type { Book } from '../../../../lib/book.js';
import { REGISTRY, anchor, startIndexer } from './node.js';

// Alice publishes a post and continues it, and reads what counts from the
// node's Memeplex indexer: through Keymaster's memeplexStatus, and through
// the indexer's own reads.
export default async function status({ gatekeeper, log }: Book) {
    const indexer = await startIndexer(gatekeeper);
    try {
        // memeplexStatus reads the indexer through the node's Drawbridge, so
        // this wallet's Keymaster is connected to a node that serves one.
        const alicesWallet = new Keymaster({ gatekeeper: indexer.node, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'passphrase' });
        await alicesWallet.loadOrCreateWallet();
        const alice = await alicesWallet.createId('Alice');

        const shown = async (did: string) => {
            const read = await alicesWallet.memeplexStatus(did);
            return read && { state: read.state, current: read.current, text: read.memeplex?.text, chain: read.chain?.length };
        };

        const post = await alicesWallet.memeplexPublish({ kind: 'post', text: 'First thoughts.' }, { registry: REGISTRY });
        await indexer.poll();
        log('Before its block:', await shown(post));

        await anchor(gatekeeper);
        await indexer.poll();
        log('Anchored:', await shown(post));

        // A continuation is a new object that names a version of the post.
        // Alice continues her own post, as she would one that a client holds
        // and will not hand over. The publication keeps the post's DID, and
        // shows the continuation, its head.
        const continuation = await alicesWallet.memeplexContinue(post, { changes: { text: 'Second thoughts.' } });
        await anchor(gatekeeper);
        await indexer.poll();
        log('Continued:', await shown(post));
        const read = await alicesWallet.memeplexStatus(continuation);
        log('Read by the continuation: publication is the post:', read?.did === post, 'head is the continuation:', read?.head === continuation);

        // The indexer's other reads, as a reading app uses them.
        const reader = new IndexerClient(indexer.url);
        const { publications } = await reader.timeline([alice]);
        log('Alice\'s timeline:', publications.map(publication => publication.memeplex?.text));
    }
    finally {
        await indexer.close();
    }
}
