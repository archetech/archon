// The head reconciliation model of `proofs/sync` (#2221), as the bridge test
// uses it: which DIDs a node asks its peer for, and which operations the peer
// sends in answer, from the two nodes' heads and accepted histories.

/**
 * The DIDs a node asks for: those the peer holds a head of that differs from
 * this node's head or that this node does not hold (`Archon.Sync.wants`).
 */
export function predictedWants(mine: Map<string, string>, theirs: Map<string, string>): string[] {
    return [...theirs].filter(([did, head]) => mine.get(did) !== head).map(([did]) => did).sort();
}

/**
 * The operations the peer sends for those DIDs: every operation of its accepted
 * history of each (`Archon.Sync.transfer`).
 */
export function predictedTransfer(histories: Map<string, string[]>, wants: string[]): string[] {
    return [...new Set(wants.flatMap(did => histories.get(did) ?? []))].sort();
}
