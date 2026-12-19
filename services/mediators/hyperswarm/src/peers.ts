export interface NodeInfo {
    name: string;
    ipfs: {
        id: string;
        addresses: string[];
    };
}

export interface PeerDeps {
    // The `node` entry a peer published in its DID document data.
    resolveNode(did: string): Promise<Partial<NodeInfo> | undefined>;
    // Resolves true only when the peer was written to the IPFS peering list.
    addPeeringPeer(id: string, addresses: string[]): Promise<boolean>;
    now?: () => number;
    onFailure?: (did: string, reason: string, retryInMs: number) => void;
    onPeered?: (did: string, node: NodeInfo) => void;
    // Replace the limits below, for tests.
    limits?: Partial<PeerLimits>;
}

export interface PeerLimits {
    // Announced DIDs tracked at once.
    tracked: number;
    // Tracked DIDs that one peer's announcements may account for.
    perSource: number;
    // Distinct IPFS nodes written to the IPFS peering list.
    peering: number;
}

// A ping lists every node its sender knows, and a network has a few dozen
// nodes, so these hold every real announcement while bounding what a peer that
// announces made-up DIDs can make this node hold, resolve and dial. Kubo keeps
// a connection open to each peering entry, which is meant for a small set.
// What is kept of a peer node's data. A node lists a handful of addresses;
// KuboClient dials at most sixteen public ones from them.
const MAX_NODE_ADDRESSES = 64;
const MAX_FIELD_LENGTH = 256;

export const PEER_LIMITS: PeerLimits = {
    tracked: 1024,
    perSource: 256,
    peering: 100,
};

const MAX_DID_LENGTH = 256;

// `ignored` is terminal: the DID resolved to this node's own IPFS node.
export type PeerStatus = 'pending' | 'peered' | 'retry' | 'ignored';

interface PeerState {
    did: string;
    status: PeerStatus;
    attempts: number;
    nextAttempt: number;
    reason?: string;
    // The peer whose announcement added it, if any.
    source?: string;
}

export const RETRY_BASE_MS = 60 * 1000;
export const RETRY_MAX_MS = 30 * 60 * 1000;

// DID aliases share a suffix, so peers are tracked by suffix.
function suffixOf(did: string): string {
    return did.split(':').pop() || '';
}

export function describeError(error: unknown): string {
    if (error instanceof Error) {
        return error.message || error.name;
    }
    if (typeof error === 'string') {
        return error || 'empty error';
    }
    if (error && typeof error === 'object') {
        const message = (error as { error?: unknown }).error;
        if (typeof message === 'string' && message) {
            return message;
        }
        try {
            return JSON.stringify(error);
        }
        catch {
            // Circular or BigInt-bearing objects cannot be serialized.
            return Object.prototype.toString.call(error);
        }
    }
    return String(error);
}

// Tracks the IPFS peering state of each node DID announced over Hyperswarm.
// A failed attempt (resolution error, missing node info, nothing dialable) is
// retried with exponential backoff rather than abandoned, because each of
// those can be transient: Gatekeeper may be busy, the DID may not be imported
// yet, or the peer may be briefly unreachable.
export class PeerTracker {
    private readonly peers = new Map<string, PeerState>();
    private readonly resolved = new Map<string, NodeInfo>();
    private readonly peerNames = new Map<string, string>();
    private reconciling?: Promise<void>;
    private readonly now: () => number;
    private readonly selfSuffix: string;
    private readonly limits: PeerLimits;
    // Tracked DIDs by the peer whose announcement added them.
    private readonly fromSource = new Map<string, number>();

    constructor(
        private readonly deps: PeerDeps,
        private readonly selfDid: string,
        private readonly self: NodeInfo,
    ) {
        this.now = deps.now ?? Date.now;
        this.selfSuffix = suffixOf(selfDid);
        this.limits = { ...PEER_LIMITS, ...deps.limits };
    }

    // Registers announced DIDs, as a peer's ping lists them. Already-known DIDs
    // keep their state. A DID is not added while the source has added as many
    // as one peer may, or while the table is full and holds no DID that has
    // failed and could make room.
    offer(dids: unknown, source?: string): void {
        if (!Array.isArray(dids)) {
            return;
        }

        for (const did of dids.slice(0, this.limits.tracked)) {
            if (typeof did !== 'string' || did.length > MAX_DID_LENGTH || !did.startsWith('did:')) {
                continue;
            }
            const suffix = suffixOf(did);
            if (!suffix || suffix === this.selfSuffix || this.peers.has(suffix)) {
                continue;
            }
            if (source !== undefined && (this.fromSource.get(source) ?? 0) >= this.limits.perSource) {
                return;
            }
            if (this.peers.size >= this.limits.tracked && !this.evictFailed()) {
                return;
            }
            this.peers.set(suffix, { did, status: 'pending', attempts: 0, nextAttempt: this.now(), source });
            if (source !== undefined) {
                this.fromSource.set(source, (this.fromSource.get(source) ?? 0) + 1);
            }
        }
    }

    // Tracked DIDs, whatever their state.
    get size(): number {
        return this.peers.size;
    }

    // Removes the DID that has failed most often, to make room for another.
    // A peered or ignored DID is kept. A real peer that is removed is offered
    // again by the next ping that lists it.
    private evictFailed(): boolean {
        let worst: [string, PeerState] | undefined;
        for (const entry of this.peers) {
            if (entry[1].status === 'retry' && (!worst || entry[1].attempts > worst[1].attempts)) {
                worst = entry;
            }
        }
        if (!worst) {
            return false;
        }

        const [suffix, peer] = worst;
        this.peers.delete(suffix);
        this.resolved.delete(peer.did);
        if (peer.source !== undefined) {
            const count = (this.fromSource.get(peer.source) ?? 1) - 1;
            if (count > 0) this.fromSource.set(peer.source, count);
            else this.fromSource.delete(peer.source);
        }
        return true;
    }

    // Attempts every due peer, one at a time. Callers share a running pass.
    reconcile(): Promise<void> {
        if (!this.reconciling) {
            this.reconciling = this.reconcileDue().finally(() => {
                this.reconciling = undefined;
            });
        }
        return this.reconciling;
    }

    // This node plus every DID that resolved to another node's IPFS info,
    // keyed by DID, as relayed in pings. A node this one cannot dial is still
    // announced: other nodes may be able to reach it.
    nodes(): Record<string, NodeInfo> {
        return { [this.selfDid]: this.self, ...Object.fromEntries(this.resolved) };
    }

    peerName(ipfsId: string): string | undefined {
        return this.peerNames.get(ipfsId);
    }

    // Distinct IPFS peer IDs of peered nodes.
    ipfsPeerCount(): number {
        return this.peerNames.size;
    }

    counts(): Record<PeerStatus, number> {
        const counts: Record<PeerStatus, number> = { pending: 0, peered: 0, retry: 0, ignored: 0 };
        for (const peer of this.peers.values()) {
            counts[peer.status] += 1;
        }
        return counts;
    }

    private async reconcileDue(): Promise<void> {
        let peer: PeerState | undefined;
        while ((peer = this.nextDue())) {
            await this.attempt(peer);
        }
    }

    private nextDue(): PeerState | undefined {
        const now = this.now();
        for (const peer of this.peers.values()) {
            if ((peer.status === 'pending' || peer.status === 'retry') && peer.nextAttempt <= now) {
                return peer;
            }
        }
        return undefined;
    }

    private async attempt(peer: PeerState): Promise<void> {
        peer.attempts += 1;

        let node: Partial<NodeInfo> | undefined;
        try {
            node = await this.deps.resolveNode(peer.did);
        }
        catch (error) {
            this.fail(peer, `DID resolution failed: ${describeError(error)}`);
            return;
        }

        const id = node?.ipfs?.id;
        // The node data is the announced DID's to choose, so only a bounded
        // copy of it is kept: up to MAX_NODE_ADDRESSES strings of at most
        // MAX_FIELD_LENGTH characters, and a name of at most that length.
        const addresses = Array.isArray(node?.ipfs?.addresses)
            ? node.ipfs.addresses.filter((a: unknown) => typeof a === 'string' && a.length <= MAX_FIELD_LENGTH).slice(0, MAX_NODE_ADDRESSES)
            : undefined;
        if (typeof id !== 'string' || !id || id.length > MAX_FIELD_LENGTH || !addresses || addresses.length === 0) {
            this.fail(peer, 'no IPFS node info in DID document');
            return;
        }

        if (id === this.self.ipfs.id) {
            // Another DID for this node; there is nothing to peer with.
            peer.status = 'ignored';
            peer.reason = 'resolves to this node';
            return;
        }

        const name = typeof node?.name === 'string' ? node.name.slice(0, MAX_FIELD_LENGTH) : '';
        const info: NodeInfo = { name, ipfs: { id, addresses } };
        this.resolved.set(peer.did, info);

        if (!this.peerNames.has(id) && this.peerNames.size >= this.limits.peering) {
            this.fail(peer, `the IPFS peering list already holds ${this.limits.peering} nodes`);
            return;
        }

        try {
            if (!await this.deps.addPeeringPeer(id, addresses)) {
                this.fail(peer, 'no advertised IPFS address was reachable');
                return;
            }
        }
        catch (error) {
            this.fail(peer, `IPFS peering failed: ${describeError(error)}`);
            return;
        }

        peer.status = 'peered';
        peer.reason = undefined;
        this.peerNames.set(id, info.name);
        this.deps.onPeered?.(peer.did, info);
    }

    private fail(peer: PeerState, reason: string): void {
        const retryInMs = Math.min(RETRY_BASE_MS * 2 ** (peer.attempts - 1), RETRY_MAX_MS);
        peer.status = 'retry';
        peer.reason = reason;
        peer.nextAttempt = this.now() + retryInMs;
        this.deps.onFailure?.(peer.did, reason, retryInMs);
    }
}
