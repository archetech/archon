import type { OwnedEntry, OwnedState, OwnedStore } from '../types.js';

// An owned-asset store held in memory: a map from each prefix to its entries.
export default class OwnedMemory implements OwnedStore {
    private state: OwnedState | null = null;
    private readonly entries = new Map<string, Map<string, string>>();

    async getOwnedState(): Promise<OwnedState | null> {
        return this.state ? { ...this.state } : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        this.state = { fingerprint: state.fingerprint, complete: state.complete };
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        for (const { prefix, entry, value } of entries) {
            let group = this.entries.get(prefix);
            if (!group) {
                group = new Map();
                this.entries.set(prefix, group);
            }
            if (!group.has(entry)) {
                group.set(entry, value);
            }
        }
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        const group = this.entries.get(prefix);
        if (!group) {
            return;
        }
        for (const entry of entries) {
            group.delete(entry);
        }
        if (group.size === 0) {
            this.entries.delete(prefix);
        }
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const group = this.entries.get(prefix);
        return group ? Array.from(group, ([entry, value]) => ({ prefix, entry, value })) : [];
    }

    async listOwnedPrefixes(): Promise<string[]> {
        return Array.from(this.entries.keys());
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        this.entries.delete(prefix);
    }

    async clearOwned(state: OwnedState): Promise<void> {
        this.entries.clear();
        await this.setOwnedState(state);
    }
}
