import { readFile } from 'fs/promises';
import promClient from 'prom-client';

import GatekeeperClient from '@didcid/clients/gatekeeper';
import { installProcessGuards } from '@didcid/common/process-guards';
import { Blocklists, MemeplexIndex } from '@didcid/memeplex';
import config from './config.js';
import { createIndexerApp } from './api.js';
import type { IndexerStatus } from './api.js';
import { Bodies, Documents } from './bodies.js';
import { Sync } from './sync.js';
import type { FeedGatekeeper } from './sync.js';

const index = new MemeplexIndex();
const state: { ready: boolean; lastPoll?: string; lastRebuild?: string } = { ready: false };
let sync: Sync | undefined;

const serviceVersionInfo = new promClient.Gauge({
    name: 'service_version_info',
    help: 'Service version information',
    labelNames: ['version', 'commit'],
});
const heldGauge = new promClient.Gauge({ name: 'memeplex_indexer_dids', help: 'DIDs whose histories the index holds' });
const publicationsGauge = new promClient.Gauge({ name: 'memeplex_indexer_publications', help: 'Objects with an attributed version' });
const syncDuration = new promClient.Histogram({
    name: 'memeplex_indexer_sync_duration_seconds',
    help: 'Time for a poll of the Gatekeeper to bring the index up to date',
    buckets: [0.01, 0.1, 1, 10, 60, 600],
});
const syncErrors = new promClient.Counter({
    name: 'memeplex_indexer_sync_errors_total',
    help: 'Polls of the Gatekeeper that failed',
});

function status(): IndexerStatus {
    const scan = sync?.scanState;

    return {
        ...state,
        ...index.size,
        bodies: index.bodies,
        documents: index.documents,
        scanning: scan?.running ?? false,
        ...(scan?.finished ? { lastScan: scan.finished } : {}),
    };
}

const seconds = (started: number) => `${((Date.now() - started) / 1000).toFixed(1)} s`;

async function main(startupComplete: () => void): Promise<void> {
    const commit = (process.env.GIT_COMMIT || 'unknown').slice(0, 7);
    let version = 'unknown';

    try {
        version = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version;
    }
    catch {
        // The version stays unknown.
    }
    serviceVersionInfo.set({ version, commit }, 1);
    console.log(`Starting Memeplex indexer v${version} (${commit})`);

    const gatekeeper = new GatekeeperClient();

    await gatekeeper.connect({
        url: config.gatekeeperURL,
        waitUntilReady: true,
        intervalSeconds: 5,
        chatty: true,
        timeoutMs: config.gatekeeperTimeout * 1000,
    });

    const feed: FeedGatekeeper = {
        getDIDs: async () => await gatekeeper.getDIDs() as string[],
        resolveVersions: dids => gatekeeper.resolveVersions(dids),
        listChanges: options => gatekeeper.listChanges(options),
        queryDocs: where => gatekeeper.queryDocs(where),
    };
    const blocklists = new Blocklists({
        lists: config.blocklists,
        read: async did => (await gatekeeper.resolveDID(did)).didDocumentData,
        log: message => console.log(message),
    });
    const source = { getText: (cid: string, limit: number) => gatekeeper.getText(cid, limit) };
    const bodies = new Bodies({ index, source });
    const documents = new Documents({ index, source });
    const syncing = new Sync({ gatekeeper: feed, index, blocklists, bodies, documents, log: message => console.log(message) });

    sync = syncing;

    const counted = () => {
        heldGauge.set(index.size.dids);
        publicationsGauge.set(index.size.publications);
    };

    // The scan that reads every DID after a start, while polls go on. One
    // that fails is started again after the next poll.
    const scan = async (): Promise<void> => {
        const started = Date.now();

        try {
            const result = await syncing.scan();

            console.log(`scan: ${result.histories} histories, ${index.size.publications} publications in ${seconds(started)}`);
        }
        catch (error) {
            syncErrors.inc();
            console.error(`scan failed: ${error}`);
        }
        finally {
            counted();
        }
    };

    // One poll at a time. A poll that finds one running is dropped: another
    // follows shortly, and takes in whatever that one did not.
    let running = false;
    const poll = async (): Promise<void> => {
        if (running) {
            return;
        }
        running = true;

        const end = syncDuration.startTimer();
        const started = Date.now();

        try {
            const result = await syncing.poll();
            const now = new Date().toISOString();

            state.lastPoll = now;
            if (result.pass === 'rebuild') {
                state.lastRebuild = now;
            }
            state.ready = syncing.complete;

            if (result.pass !== 'changes') {
                console.log(`${result.pass}: ${result.histories} histories, ${index.size.publications} publications in ${seconds(started)}`);
            }
            else if (result.histories > 0) {
                console.log(`poll: ${result.histories} histories, ${index.size.publications} publications`);
            }
        }
        catch (error) {
            syncErrors.inc();
            console.error(`poll failed: ${error}`);
        }
        finally {
            end();
            counted();
            running = false;
        }

        if (syncing.needsScan) {
            void scan();
        }
    };

    const app = createIndexerApp({ index, status, version: { version, commit } });

    app.get('/metrics', async (_req, res) => {
        res.set('Content-Type', promClient.register.contentType);
        res.end(await promClient.register.metrics());
    });

    await new Promise<void>((resolve, reject) => {
        const server = app.listen(config.port, config.bindAddress, () => {
            console.log(`Memeplex indexer listening on ${config.bindAddress}:${config.port}`);
            resolve();
        });

        server.once('error', reject);
    });

    // The Gatekeeper answers and the port is bound. From here a failure is
    // logged, and the passes that follow try again.
    startupComplete();

    // The first poll reads the Memeplex objects and grants the node has data
    // for, and the index answers once it has; a scan then reads the rest.
    await poll();
    setInterval(() => void poll(), config.pollInterval * 1000);
}

// Fatal until startup is complete: a process that is listening with no
// Gatekeeper behind it would pass a health check and answer nothing.
main(installProcessGuards('Memeplex indexer')).catch(error => {
    console.error(`Memeplex indexer failed to start: ${error}`);
    process.exit(1);
});
