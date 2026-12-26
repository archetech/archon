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

// The DIDs each controller controls, in ascending DID order, kept from the same
// resolved documents as the search index.
export default class ControllerIndex {
    private controllerOf = new Map<string, string>();
    private byController = new Map<string, string[]>();

    store(did: string, doc: object): void {
        const controller = listedController(doc);
        if (controller === this.controllerOf.get(did)) return;
        this.delete(did);
        if (controller === undefined) return;
        this.controllerOf.set(did, controller);
        let dids = this.byController.get(controller);
        if (!dids) {
            dids = [];
            this.byController.set(controller, dids);
        }
        dids.splice(ControllerIndex.firstAfter(dids, did), 0, did);
    }

    delete(did: string): void {
        const controller = this.controllerOf.get(did);
        if (controller === undefined) return;
        this.controllerOf.delete(did);
        const dids = this.byController.get(controller)!;
        dids.splice(ControllerIndex.firstAfter(dids, did) - 1, 1);
        if (!dids.length) this.byController.delete(controller);
    }

    clear(): void {
        this.controllerOf.clear();
        this.byController.clear();
    }

    // Up to `limit` DIDs that `controller` controls, after `after` in ascending
    // order, and whether more follow.
    page(controller: string, after: string | undefined, limit: number): { dids: string[]; more: boolean } {
        const dids = this.byController.get(controller) ?? [];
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
