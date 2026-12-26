interface DocumentLike {
    didDocument?: { controller?: unknown };
    didDocumentMetadata?: { deactivated?: unknown };
    didDocumentRegistration?: { type?: unknown; validUntil?: unknown };
}

// The controller under which the index lists a resolved document, if any. Only
// assets are listed: an agent's document can name the agent itself as its
// controller. Deactivated assets and assets with `validUntil` are left out,
// which are the rules a wallet applies to the assets it owns.
export function listedController(doc: object): string | undefined {
    const { didDocument, didDocumentMetadata, didDocumentRegistration } = doc as DocumentLike;
    if (didDocumentRegistration?.type !== 'asset') return undefined;
    if (didDocumentRegistration.validUntil !== undefined && didDocumentRegistration.validUntil !== null) return undefined;
    if (didDocumentMetadata?.deactivated === true) return undefined;
    const controller = didDocument?.controller;
    return typeof controller === 'string' && controller ? controller : undefined;
}

// The DIDs each controller controls, kept from the same resolved documents as
// the search index. A controller's DIDs are a set, so adding or removing one
// costs the same however many it controls, and they are sorted when a page is
// read after a change. Pages are listed in ascending DID order; DIDs are ASCII,
// so this is the byte order the Rust port's `BTreeSet` keeps.
export default class ControllerIndex {
    private controllerOf = new Map<string, string>();
    private byController = new Map<string, { dids: Set<string>; sorted?: string[] }>();

    store(did: string, doc: object): void {
        const controller = listedController(doc);
        if (controller === this.controllerOf.get(did)) return;
        this.delete(did);
        if (controller === undefined) return;
        this.controllerOf.set(did, controller);
        let entry = this.byController.get(controller);
        if (!entry) {
            entry = { dids: new Set() };
            this.byController.set(controller, entry);
        }
        entry.dids.add(did);
        entry.sorted = undefined;
    }

    delete(did: string): void {
        const controller = this.controllerOf.get(did);
        if (controller === undefined) return;
        this.controllerOf.delete(did);
        const entry = this.byController.get(controller)!;
        entry.dids.delete(did);
        entry.sorted = undefined;
        if (!entry.dids.size) this.byController.delete(controller);
    }

    clear(): void {
        this.controllerOf.clear();
        this.byController.clear();
    }

    // Up to `limit` DIDs that `controller` controls, after `after` in ascending
    // order, and whether more follow.
    page(controller: string, after: string | undefined, limit: number): { dids: string[]; more: boolean } {
        const entry = this.byController.get(controller);
        if (!entry) return { dids: [], more: false };
        entry.sorted ??= [...entry.dids].sort();
        const dids = entry.sorted;
        const start = after === undefined ? 0 : ControllerIndex.firstAfter(dids, after);
        return { dids: dids.slice(start, start + limit), more: start + limit < dids.length };
    }

    // The position of the first entry greater than `value`.
    private static firstAfter(sorted: string[], value: string): number {
        let start = 0;
        let end = sorted.length;
        while (start < end) {
            const middle = (start + end) >>> 1;
            if (sorted[middle] <= value) start = middle + 1;
            else end = middle;
        }
        return start;
    }
}
