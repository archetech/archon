// Pure interpretation of an accepted predecessor-ordered history. Callers
// retain their own cutoff, verification, metadata and locking boundaries.
import type { DidCidDocument, GatekeeperEvent, Operation } from './types.js';
import { hasChainMetadata, isUnanchoredRegistry } from './event-policy.js';

function registryAfter(registry: string | undefined, operation: Operation): string | undefined {
    return operation.type === 'update'
        ? operation.doc?.didDocumentRegistration?.registry ?? registry : registry;
}

// The old registry confirms a migration; its replacement governs successors.
export function expectedRegistryForIndex(events: GatekeeperEvent[], index: number): string | undefined {
    let registry = events[0]?.operation.registration?.registry;
    for (let i = 1; i < index && i < events.length; i++) {
        registry = registryAfter(registry, events[i].operation);
    }
    return registry;
}

export function* historyEntries(events: GatekeeperEvent[]) {
    let expectedRegistry = events[0]?.operation.registration?.registry;
    let confirmed = true; // Public genesis confirmation is unconditional.
    for (const [index, event] of events.entries()) {
        if (index > 0) confirmed = confirmed && event.registry === expectedRegistry;
        yield { event, expectedRegistry, confirmed };
        expectedRegistry = registryAfter(expectedRegistry, event.operation);
    }
}

// Always scan the whole confirmed prefix, independently of a resolver cutoff.
// A publicly confirmed genesis supplies chain evidence only on its expected registry.
export function hasAnchoredPrefix(events: GatekeeperEvent[]): boolean {
    let anchored = false;
    for (const { event, expectedRegistry, confirmed } of historyEntries(events)) {
        if (!confirmed) break;
        if (event.registry === expectedRegistry && !isUnanchoredRegistry(event.registry)) {
            if (!hasChainMetadata(event.ordinal, event.registration)) return false;
            anchored = true;
        }
    }
    return anchored;
}

// Whether two accepted histories differ at most in the receipt of their shared
// creation, where neither receipt is on a chain. Authorization by a controller
// never reads such a receipt: a creation is confirmed unconditionally, no
// resolution cutoff excludes it, and only a receipt on a chain registry can
// anchor the controller's prefix (hasAnchoredPrefix).
export function differsOnlyInUnanchoredCreationReceipt(
    before: GatekeeperEvent[],
    after: GatekeeperEvent[],
    equal: (a: unknown, b: unknown) => boolean
): boolean {
    if (!before.length || before.length !== after.length) return false;
    const [first, ...rest] = before;
    const [next, ...remaining] = after;
    return first.operation.type === 'create'
        && isUnanchoredRegistry(first.registry) && isUnanchoredRegistry(next.registry)
        && equal(first.operation, next.operation)
        && equal(rest, remaining);
}

export function applyComponents(doc: DidCidDocument, operation: Operation, did: string): void {
    if (operation.type === 'update') {
        const next = operation.doc || {};
        // Replace whole supplied components; preserve omitted components.
        if (next.didDocument !== undefined) doc.didDocument = next.didDocument;
        if (next.didDocumentData !== undefined) doc.didDocumentData = next.didDocumentData;
        if (next.didDocumentRegistration !== undefined) doc.didDocumentRegistration = next.didDocumentRegistration;
    }
    else if (operation.type === 'delete') {
        doc.didDocument = { id: did };
        doc.didDocumentData = {};
    }
}
