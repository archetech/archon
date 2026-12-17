import { continuesOf, validateObject } from '@didcid/memeplex';
import type { Blocklists, MemeplexIndex, ResolvedVersion } from '@didcid/memeplex';

// Keeping an index in step with a Gatekeeper: docs/plans/memeplex-1436.md, "A
// graph anyone can reconstruct".
//
// The Gatekeeper says which DIDs have changed, and what every version of each
// is. Those versions are handed to the index, which applies the Memeplex rules to
// them. Being told of a DID twice, or of one that turns out not to be a Memeplex
// object, changes nothing.

/** As much of a Gatekeeper as the indexer reads. */
export interface FeedGatekeeper {
    /** Every DID the node has. */
    getDIDs(): Promise<string[]>;
    /** Every version of each DID, as the Gatekeeper resolves it; none for a DID it does not have. */
    resolveVersions(dids: string[]): Promise<ResolvedVersion[][]>;
    /**
     * The DIDs whose histories changed after a sequence, oldest first, with the
     * epoch the sequences belong to. With no sequence, only where the node stands.
     */
    listChanges(options?: { since?: number; limit?: number }): Promise<{
        epoch: string;
        sequence: number;
        changes: { did: string; sequence: number }[];
    }>;
    /** The DIDs whose current data matches a query (`POST /api/v1/query`). */
    queryDocs(where: Record<string, unknown>): Promise<string[]>;
}

export interface SyncOptions {
    gatekeeper: FeedGatekeeper;
    index: MemeplexIndex;
    /** Changes read in one request. The Gatekeeper allows 1 to 1000. */
    pageSize?: number;
    /** DIDs whose versions are asked for in one request. The Gatekeeper allows at most 100. */
    exportSize?: number;
    /** Requests for versions that are in flight at once. */
    concurrency?: number;
    /**
     * The block lists the site applies. Each is read at a start or rebuild
     * and again when its DID is in the changes; a list that could not be read
     * is retried at every poll. The index is given the DIDs they block.
     */
    blocklists?: Blocklists;
    /**
     * Reads the bodies of articles and papers for search. Told to start after
     * a start, a rebuild or a scan, and after each page of changes is in the
     * index, and runs in the background, so that neither waits for it.
     */
    bodies?: { read(): void };
    /** Reads the documents of published collections, told to start when `bodies` is. */
    documents?: { read(): void };
    log?: (message: string) => void;
}

export interface SyncResult {
    /**
     * What was read: at a start, the candidates and the DIDs they name; at a
     * rebuild or a scan, every DID the node has; otherwise the changes.
     */
    pass: 'start' | 'rebuild' | 'scan' | 'changes';
    /** DIDs whose versions were read and handed to the index. */
    histories: number;
}

/**
 * Every DID whose current data is a Memeplex object or a grant: `$.*` matches
 * the keys at the top of a DID's data. A DID whose latest version is a
 * deletion has no data, so a withdrawn object or a revoked grant is not found.
 */
export const CANDIDATES = { '$.*': { $in: ['memeplex', 'memeplexGrant'] } };

/** How many times a start reads the DIDs named by what it read last. */
export const START_ROUNDS = 8;

/**
 * The DIDs a history names that the index reads to show it as a full read
 * shows it (index-core.ts): the grants its versions name, which attribute it;
 * the object it continues, which its chain starts from; each version's target
 * and the targets of its relations, which can be withdrawn and are still
 * shown; and its author, whose name `authors` searches.
 */
export function namedBy(history: ResolvedVersion[]): string[] {
    const named = new Set<string>();
    const continued = continuesOf(history)?.did;

    if (continued !== undefined) {
        named.add(continued);
    }
    for (const version of history) {
        const memeplex = (version.didDocumentData as Record<string, any> | undefined)?.memeplex;

        // Only a valid version is followed, so that each names at most its
        // grant, author, target and the schema's limit of relations. An
        // invalid object is never attributed and the scan reads what it names.
        if (validateObject(memeplex) !== 'valid') {
            continue;
        }

        const relations = Array.isArray(memeplex.relations) ? memeplex.relations.map((each: any) => each?.target) : [];

        for (const each of [memeplex.grant, memeplex.author, memeplex.target, ...relations]) {
            if (typeof each === 'string') {
                named.add(each);
            }
        }
    }

    return [...named];
}

export class Sync {
    private readonly pageSize: number;
    private readonly exportSize: number;
    private readonly concurrency: number;
    /**
     * Where the index stands in the Gatekeeper's changes: the run of the
     * Gatekeeper the sequence belongs to, and the last change taken in.
     * Undefined until the first start or rebuild.
     */
    private position: { epoch: string; sequence: number } | undefined;
    /** Whether every DID the node has has been read once, by a scan or a rebuild. */
    private everything = false;
    private scanning: Promise<SyncResult> | undefined;
    private lastScan: string | undefined;
    /**
     * While a scan runs, the writes of polls and rebuilds are counted, and
     * each DID is mapped to the count at its last such write. A scan does not
     * write a DID that was written after it asked for it: what it read may be
     * older. A poll's own read is never left behind, because whatever changes
     * after the poll listed its changes is in the next poll's changes.
     */
    private writes = 0;
    private written = new Map<string, number>();

    constructor(private readonly options: SyncOptions) {
        this.pageSize = options.pageSize ?? 1000;
        this.exportSize = options.exportSize ?? 100;
        this.concurrency = options.concurrency ?? 4;
    }

    /** Whether the index holds every Memeplex object and grant the node has data for, and follows the changes. */
    get complete(): boolean {
        return this.position !== undefined;
    }

    /** Whether the index follows the changes and no scan or rebuild has read every DID since it started. */
    get needsScan(): boolean {
        return this.complete && !this.everything && !this.scanning;
    }

    /** Whether a scan is running, and when the last one finished. */
    get scanState(): { running: boolean; finished?: string } {
        return { running: this.scanning !== undefined, ...(this.lastScan ? { finished: this.lastScan } : {}) };
    }

    /**
     * Reads the versions of each DID, in batches of `exportSize` with up to
     * `concurrency` in flight, and hands them to the index. `read` is told of
     * each history handed over. A failed batch fails the whole read and stops
     * the batches not yet asked for.
     */
    private async refresh(dids: string[], { scan = false, read }: { scan?: boolean; read?: (history: ResolvedVersion[]) => void } = {}): Promise<number> {
        const { gatekeeper, index } = this.options;
        const batches: string[][] = [];
        let next = 0;
        let failed = false;

        for (let start = 0; start < dids.length; start += this.exportSize) {
            batches.push(dids.slice(start, start + this.exportSize));
        }

        const worker = async () => {
            while (!failed && next < batches.length) {
                const batch = batches[next++];
                const asked = this.writes;
                let histories: ResolvedVersion[][];

                try {
                    histories = await gatekeeper.resolveVersions(batch);
                }
                catch (error) {
                    failed = true;
                    throw error;
                }

                batch.forEach((did, position) => {
                    // A DID the Gatekeeper no longer has comes back empty, which
                    // removes it. One that is neither an object nor a grant is not kept.
                    const history = histories[position] ?? [];

                    if (scan) {
                        if ((this.written.get(did) ?? 0) > asked) {
                            return;
                        }
                    }
                    else if (this.scanning) {
                        this.written.set(did, ++this.writes);
                    }
                    index.put(did, history);
                    read?.(history);
                });
            }
        };

        // Every started worker settles before a failure is passed on, so that
        // no batch of a failed scan writes after the scan's state is released.
        const settled = await Promise.allSettled(Array.from({ length: Math.min(this.concurrency, batches.length) }, worker));
        const rejected = settled.find(each => each.status === 'rejected');

        if (rejected) {
            throw (rejected as PromiseRejectedResult).reason;
        }
        return dids.length;
    }

    /**
     * Fills the index from the DIDs whose current data is a Memeplex object
     * or a grant, and the DIDs those name, round after round until nothing
     * new is named. That leaves out only withdrawn objects and revoked
     * grants that nothing read names, which a scan reads.
     *
     * Where the Gatekeeper's changes stand is noted first, so that whatever
     * changes while this runs is taken in by the polls that follow.
     */
    private async start(): Promise<SyncResult> {
        const { gatekeeper } = this.options;
        const { epoch, sequence } = await gatekeeper.listChanges();
        const read = new Set<string>();
        let waiting = [...new Set(await gatekeeper.queryDocs(CANDIDATES))];

        for (let round = 0; waiting.length > 0; round += 1) {
            if (round === START_ROUNDS) {
                this.options.log?.(`start: ${waiting.length} named DIDs not read after ${START_ROUNDS} rounds, left to the scan`);
                break;
            }

            const named = new Set<string>();

            waiting.forEach(did => read.add(did));
            await this.refresh(waiting, { read: history => namedBy(history).forEach(did => named.add(did)) });
            waiting = [...named].filter(did => !read.has(did));
        }

        await this.readBlocklists(this.options.blocklists?.lists ?? []);
        this.position = { epoch, sequence };
        this.options.bodies?.read();
        this.options.documents?.read();
        return { pass: 'start', histories: read.size };
    }

    /**
     * Reads every DID the node has, and every DID the index holds in case
     * the node no longer has it, while polls go on. One runs at a time: a
     * second call returns the one running.
     */
    scan(): Promise<SyncResult> {
        if (!this.scanning) {
            this.scanning = this.readEverything(true).then(result => {
                this.lastScan = new Date().toISOString();
                return result;
            }).finally(() => {
                this.scanning = undefined;
                this.written.clear();
            });
        }

        return this.scanning;
    }

    private async readEverything(scan: boolean): Promise<SyncResult> {
        const { gatekeeper, index } = this.options;
        const dids = new Set([...await gatekeeper.getDIDs(), ...index.dids()]);
        const histories = await this.refresh([...dids], { scan });

        this.everything = true;
        this.options.bodies?.read();
        this.options.documents?.read();
        return { pass: scan ? 'scan' : 'rebuild', histories };
    }

    /**
     * Reads every DID the node has, as `scan` does, and only then takes the
     * Gatekeeper's changes from where they stood before it began. The index
     * answers throughout from what it holds.
     */
    async rebuild(): Promise<SyncResult> {
        // A scan that is still running read the previous run of the
        // Gatekeeper, and a batch it asked for before the rebuild lists the
        // DIDs could put back a history the rebuild never sees. It finishes
        // first, whether or not it succeeds.
        await this.scanning?.catch(() => undefined);

        const { epoch, sequence } = await this.options.gatekeeper.listChanges();
        const result = await this.readEverything(false);

        await this.readBlocklists(this.options.blocklists?.lists ?? []);
        this.position = { epoch, sequence };
        return result;
    }

    /** Reads the block lists named, with any that could not be read before, and applies them to the index. */
    private async readBlocklists(dids: Iterable<string>): Promise<void> {
        const { blocklists, index } = this.options;

        if (blocklists && await blocklists.read([...blocklists.unread, ...dids])) {
            index.setBlocked(blocklists.blocked());
        }
    }

    /**
     * Takes in what has changed since the last poll. The first poll starts
     * the index from the candidates. One that finds the Gatekeeper in a new
     * run, whose sequences are not the ones held, reads everything.
     */
    async poll(): Promise<SyncResult> {
        if (!this.position) {
            return this.start();
        }

        const { gatekeeper } = this.options;
        let histories = 0;

        for (;;) {
            const page = await gatekeeper.listChanges({ since: this.position.sequence, limit: this.pageSize });

            if (page.epoch !== this.position.epoch) {
                return this.rebuild();
            }

            const dids = page.changes.map(change => change.did);

            histories += await this.refresh(dids);
            this.options.bodies?.read();
            this.options.documents?.read();
            // A list that fails to read stays unread and is retried, so the
            // page can be left behind either way.
            await this.readBlocklists(dids);

            // Only once its DIDs are in the index is a page behind us. Had the
            // read of them failed, the next poll asks for the same changes again.
            const last = page.changes.at(-1);

            if (last) {
                this.position = { epoch: page.epoch, sequence: last.sequence };
            }
            if (page.changes.length < this.pageSize) {
                return { pass: 'changes', histories };
            }
        }
    }
}
