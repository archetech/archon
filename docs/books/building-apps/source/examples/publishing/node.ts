import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import type { GatekeeperEvent, GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { Sync } from '../../../../../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp } from '../../../../../../services/memeplex-indexer/src/api.ts';

// What a node does for this chapter's examples, which they do themselves
// because they run on a node in their own process: anchoring on a chain, which
// a chain mediator does, and serving a Memeplex indexer through Drawbridge.

// The registry the examples publish on. Memeplex attributes objects only on
// the mainnets it permits.
export const REGISTRY = 'BTC:mainnet';

// Puts every operation waiting for the registry into a new block, as the
// node's chain mediator does when it finds its batch on the chain.
export async function anchor(gatekeeper: GatekeeperInterface, registry = REGISTRY): Promise<void> {
    const operations = await gatekeeper.getQueue(registry);
    const height = ((await gatekeeper.getBlock(registry))?.height ?? 0) + 1;
    const time = new Date();

    await gatekeeper.addBlock(registry, { height, hash: `block-${height}`, time: Math.floor(time.getTime() / 1000) });
    await gatekeeper.importBatch(operations.map((operation, opidx) => ({
        registry,
        time: time.toISOString(),
        ordinal: [height, 0, opidx],
        registration: { height, index: 0, txid: `tx-${height}`, batch: `did:cid:batch-${height}`, opidx },
        operation,
    })) as GatekeeperEvent[]);
    await gatekeeper.processEvents();
    await gatekeeper.clearQueue(registry, operations);
}

export interface Indexer {
    // The node as a Keymaster reaches it: the Gatekeeper, and Drawbridge's
    // read of the indexer that `memeplexStatus` uses.
    node: GatekeeperInterface;
    // The indexer's own address, for `IndexerClient` from
    // `@didcid/memeplex/client`.
    url: string;
    // Reads the node's changes now. A running indexer reads them every few
    // seconds.
    poll(): Promise<void>;
    close(): Promise<void>;
}

// Starts the Memeplex indexer's code over the node, and serves it at
// /memeplex, as Drawbridge does.
export async function startIndexer(gatekeeper: GatekeeperInterface): Promise<Indexer> {
    const index = new MemeplexIndex();
    // What the indexer reads arrives as JSON over HTTP on a node.
    const copied = <T>(value: T): T => JSON.parse(JSON.stringify(value));
    const sync = new Sync({
        index,
        gatekeeper: {
            getDIDs: async () => await gatekeeper.getDIDs() as string[],
            listChanges: options => gatekeeper.listChanges(options),
            queryDocs: where => gatekeeper.queryDocs(where),
            resolveVersions: async dids => copied(await gatekeeper.resolveVersions(dids)) as unknown as ResolvedVersion[][],
        },
    });
    await sync.poll();

    const app = express().use('/memeplex', createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'book', commit: 'book' } }));
    const server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const drawbridge = new DrawbridgeClient();
    await drawbridge.connect({ url: origin });

    const node = new Proxy(gatekeeper, {
        get(target, name) {
            if (name === 'getMemeplexPublication') {
                return (did: string) => drawbridge.getMemeplexPublication(did);
            }
            const value = (target as any)[name];
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });

    return {
        node,
        url: `${origin}/memeplex`,
        poll: async () => { await sync.poll(); },
        close: () => new Promise(resolve => server.close(() => resolve())),
    };
}
