import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import MemoryClient from '@didcid/ipfs/memory';
import { MemeplexIndex } from '@didcid/memeplex';
import type { ResolvedVersion } from '@didcid/memeplex';
import { Sync } from '../../services/memeplex-indexer/src/sync.ts';
import { createIndexerApp } from '../../services/memeplex-indexer/src/api.ts';
import { createGatekeeperApp } from '../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../services/gatekeeper/server/src/config.js';
import { anchor } from '../../docs/books/building-apps/source/examples/publishing/node.ts';
import { newBookNode } from './book-node.ts';

// A node for the Python examples that anchor on BTC:mainnet, which the test
// stack does not support. It is the in-process node of the TypeScript
// examples, served over HTTP: the Gatekeeper's API, a Memeplex indexer at
// /memeplex, as Drawbridge serves one, and POST /book/anchor, which anchors
// everything waiting for BTC:mainnet in a new block, as publishing/node.ts
// does for the TypeScript examples and a chain mediator does on a node.
export interface ChainNode {
    url: string;
    close(): Promise<void>;
}

export async function startChainNode(): Promise<ChainNode> {
    const ipfs = new MemoryClient();
    await ipfs.start();
    const gatekeeper = newBookNode(ipfs);

    const index = new MemeplexIndex();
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

    const { app: node } = createGatekeeperApp({
        gatekeeper,
        config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' },
        ready: true,
        httpLogging: false,
    });
    const app = express();
    // Express 4 does not pass on a rejected promise, so each handler does.
    app.post('/book/anchor', (_req, res, next) => {
        anchor(gatekeeper).then(() => res.json(true), next);
    });
    // A running indexer reads the node's changes every few seconds; this one
    // reads them before each answer, so it has always caught up.
    app.use('/memeplex', (_req, _res, next) => {
        sync.poll().then(() => next(), next);
    }, createIndexerApp({ index, status: () => ({ ready: true, ...index.size }), version: { version: 'book', commit: 'book' } }));
    app.use(node);

    const server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: async () => {
            await new Promise<void>(resolve => server.close(() => resolve()));
            await ipfs.stop();
        },
    };
}
