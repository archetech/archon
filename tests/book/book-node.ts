import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import type MemoryClient from '@didcid/ipfs/memory';
import type { Operation } from '@didcid/clients/gatekeeper-types';
import { createEvents } from '../../services/mediators/hyperswarm/src/events.ts';

// A node whose Hyperswarm mediator has already shared each operation and
// merged it back, as a running node's mediator does within seconds, so an
// update on hyperswarm is confirmed when the example reads it.
export class BookNode extends Gatekeeper {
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

    private async merge() {
        const queue = await this.getQueue('hyperswarm');
        if (queue.length) {
            await this.clearQueue('hyperswarm', queue);
            await this.importBatch(createEvents(queue));
            await this.processEvents();
        }
    }
}

// BTC:mainnet is there for the examples that anchor what they publish on it
// themselves, as its mediator would (09-publishing/node.ts).
export function newBookNode(ipfs: MemoryClient): BookNode {
    return new BookNode({ db: new DbJsonMemory('book'), ipfs, registries: ['local', 'hyperswarm', 'BTC:mainnet'] });
}
