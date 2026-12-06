import { BODY_LIMIT } from '@didcid/memeplex';
import type { MemeplexIndex } from '@didcid/memeplex';

// Reading the bodies of articles and papers for search. A body is on IPFS,
// named by CID, and is read through the Gatekeeper with a limit, so that the
// node stops reading at it and refuses a larger body. Bodies are read in the
// background, a few at a time, and handed to the index as each arrives; a
// search covers the bodies read so far, and nothing else waits for them.

/** As much of a Gatekeeper as reading bodies needs. */
export interface BodySource {
    /** The text stored under a CID, reading at most `limit` bytes. Throws for a larger one. */
    getText(cid: string, limit: number): Promise<string | null>;
}

export interface BodyOptions {
    index: MemeplexIndex;
    source: BodySource;
    /** Bodies read at once. */
    concurrency?: number;
    /** The most bytes of one body to read. */
    limit?: number;
}

export class Bodies {
    private readonly concurrency: number;
    private readonly limit: number;
    private readonly reading = new Set<string>();
    private waiting: (() => void)[] = [];

    constructor(private readonly options: BodyOptions) {
        this.concurrency = options.concurrency ?? 4;
        this.limit = options.limit ?? BODY_LIMIT;
    }

    /**
     * Starts reading the bodies the index wants, up to the concurrency, and
     * returns at once. Each read that ends starts the next.
     */
    read(): void {
        while (this.reading.size < this.concurrency) {
            const cid = this.next();

            if (cid === undefined) {
                break;
            }
            this.reading.add(cid);
            void this.readOne(cid);
        }
        if (this.reading.size === 0) {
            const waiting = this.waiting;

            this.waiting = [];
            waiting.forEach(resolve => resolve());
        }
    }

    /** Resolves once no body is being read and the index wants none. */
    idle(): Promise<void> {
        if (this.reading.size === 0) {
            return Promise.resolve();
        }

        return new Promise(resolve => this.waiting.push(resolve));
    }

    // The first body the index wants that is not being read.
    private next(): string | undefined {
        for (const cid of this.options.index.wantedBodies()) {
            if (!this.reading.has(cid)) {
                return cid;
            }
        }

        return undefined;
    }

    // A body that is too large, that the node does not have, or that fails to
    // read for any other reason is handed over as unreadable, and is read again
    // when a publication that refers to it changes.
    private async readOne(cid: string): Promise<void> {
        let text: string | undefined;

        try {
            const read = await this.options.source.getText(cid, this.limit);

            text = typeof read === 'string' ? read : undefined;
        }
        catch {
            text = undefined;
        }
        this.options.index.setBody(cid, text);
        this.reading.delete(cid);
        this.read();
    }
}
