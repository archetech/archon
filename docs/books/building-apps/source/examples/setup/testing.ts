import assert from 'node:assert/strict';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import MemoryClient from '@didcid/ipfs/memory';
import Keymaster from '@didcid/keymaster';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import CipherNode from '@didcid/cipher/node';
import type { GatekeeperEvent, Operation } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../lib/book.js';

// The code under test: an app function that gives an identity a display name,
// and one that reads another identity's name from its DID.
async function setName(keymaster: Keymaster, name: string): Promise<void> {
    await keymaster.mergeData((await keymaster.fetchIdInfo()).did, { name });
}

async function nameOf(keymaster: Keymaster, did: string): Promise<string | undefined> {
    const data = (await keymaster.resolveDID(did)).didDocumentData as { name?: string } | undefined;
    return data?.name;
}

// A node in this process, with nothing behind it but memory. On a running
// node, the Hyperswarm mediator shares each update and merges it back within
// seconds, which makes it confirmed; this node does that at once, so a test
// reads its own updates as confirmed.
class TestNode extends Gatekeeper {
    async updateDID(operation: Operation): Promise<boolean> {
        const ok = await super.updateDID(operation);
        await this.merge();
        return ok;
    }

    async deleteDID(operation: Operation): Promise<boolean> {
        const ok = await super.deleteDID(operation);
        await this.merge();
        return ok;
    }

    private async merge(): Promise<void> {
        const queue = await this.getQueue('hyperswarm');
        if (queue.length) {
            await this.clearQueue('hyperswarm', queue);
            await this.importBatch(queue.map((operation, index): GatekeeperEvent => ({
                registry: 'hyperswarm',
                time: operation.proof?.created ?? '',
                ordinal: [Date.now(), index],
                operation,
            })));
            await this.processEvents();
        }
    }
}

export default async function testing({ log }: Book) {
    const ipfs = new MemoryClient();
    await ipfs.start();
    const node = new TestNode({ db: new DbJsonMemory('test'), ipfs, registries: ['local', 'hyperswarm'] });

    // Each user is a Keymaster with a wallet that lives only in memory.
    const newUser = async () => {
        const keymaster = new Keymaster({ gatekeeper: node, wallet: new WalletJsonMemory(), cipher: new CipherNode(), passphrase: 'test' });
        await keymaster.loadOrCreateWallet();
        return keymaster;
    };

    try {
        const alicesWallet = await newUser();
        const bobsWallet = await newUser();
        const alice = await alicesWallet.createId('Alice');
        await bobsWallet.createId('Bob');

        await setName(alicesWallet, 'Alice Liddell');
        assert.equal(await nameOf(bobsWallet, alice), 'Alice Liddell');
        log('Bob reads the name Alice set:', await nameOf(bobsWallet, alice));

        await setName(alicesWallet, 'Alice');
        assert.equal(await nameOf(bobsWallet, alice), 'Alice');
        log('And her change to it:', await nameOf(bobsWallet, alice));
    }
    finally {
        await ipfs.stop();
    }
}
