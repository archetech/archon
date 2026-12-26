import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import type { OwnedEntry, OwnedState, OwnedStore } from '../types.js';

// The owned-asset store of a JSON wallet: a log beside the wallet file, named
// after it (`wallet.json` -> `wallet.json.owned`), so that wallets sharing a
// folder keep separate logs. Each line is one JSON record:
//
//   {"state":{"fingerprint":"...","complete":true}}
//   {"add":["<prefix>","<entry>","<value>"]}
//   {"remove":["<prefix>","<entry>"]}
//   {"drop":"<prefix>"}
//
// Each change appends records and flushes them. A last line without its line
// feed was cut short by a crash: reading ignores it, and the next append first
// truncates the file to the last whole record. When removed and superseded
// records outnumber live entries, the log is rewritten without them through a
// temporary file and a rename. Appends and rewrites hold a lock file
// (`<log>.lock`, created exclusively), since a CLI beside a service can append
// while the other rewrites. The Python JsonWalletStore reads and writes the
// same log and takes the same lock.

const LOCK_WAIT_MS = 30_000;
// A lock older than this was left by a process that stopped holding it. The
// holder refreshes the lock's time during long work (refreshLock), so age
// alone marks a holder that stopped.
const LOCK_STALE_MS = 10_000;
// Lines written between two refreshes of the lock during an append or a rewrite.
const REWRITE_CHUNK = 10_000;

type OwnedRecord =
    | { state: OwnedState }
    | { add: [string, string, string] }
    | { remove: [string, string] }
    | { drop: string };

interface Snapshot {
    ino: number;
    size: number;
    mtimeMs: number;
    state: OwnedState | null;
    groups: Map<string, Map<string, string>>;
    // Whole records in the file, and the live entries among them.
    records: number;
    live: number;
}

function emptySnapshot(): Snapshot {
    return { ino: 0, size: 0, mtimeMs: 0, state: null, groups: new Map(), records: 0, live: 0 };
}

function apply(snapshot: Snapshot, record: OwnedRecord): void {
    if ('state' in record) {
        snapshot.state = { fingerprint: String(record.state.fingerprint), complete: !!record.state.complete };
    }
    else if ('add' in record) {
        const [prefix, entry, value] = record.add;
        let group = snapshot.groups.get(prefix);
        if (!group) {
            group = new Map();
            snapshot.groups.set(prefix, group);
        }
        if (!group.has(entry)) {
            snapshot.live += 1;
        }
        group.set(entry, value);
    }
    else if ('remove' in record) {
        const [prefix, entry] = record.remove;
        const group = snapshot.groups.get(prefix);
        if (group?.delete(entry)) {
            snapshot.live -= 1;
            if (group.size === 0) {
                snapshot.groups.delete(prefix);
            }
        }
    }
    else if ('drop' in record) {
        const group = snapshot.groups.get(record.drop);
        if (group) {
            snapshot.live -= group.size;
            snapshot.groups.delete(record.drop);
        }
    }
}

function line(record: OwnedRecord): string {
    return JSON.stringify(record) + '\n';
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export default class OwnedLog implements OwnedStore {
    readonly logName: string;
    private readonly lockName: string;
    private snapshot: Snapshot | null = null;

    constructor(logName: string) {
        this.logName = logName;
        this.lockName = `${logName}.lock`;
    }

    // The log as it is now, read again only when the file has changed.
    private read(): Snapshot {
        let stat: fs.Stats;
        try {
            stat = fs.statSync(this.logName);
        }
        catch (error: any) {
            if (error?.code === 'ENOENT') {
                this.snapshot = emptySnapshot();
                return this.snapshot;
            }
            throw error;
        }

        const cached = this.snapshot;
        if (cached && cached.ino === stat.ino && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
            return cached;
        }

        const text = fs.readFileSync(this.logName, 'utf-8');
        const snapshot = emptySnapshot();
        const lines = text.split('\n');
        // The text after the last line feed is a record cut short, or nothing.
        lines.pop();
        for (const text of lines) {
            snapshot.records += 1;
            try {
                apply(snapshot, JSON.parse(text));
            }
            catch {
                // A record that cannot be read counts as a removed one.
            }
        }
        snapshot.ino = stat.ino;
        snapshot.size = stat.size;
        snapshot.mtimeMs = stat.mtimeMs;
        this.snapshot = snapshot;
        return snapshot;
    }

    private async locked<T>(work: () => T): Promise<T> {
        const deadline = Date.now() + LOCK_WAIT_MS;
        fs.mkdirSync(path.dirname(this.logName), { recursive: true });

        for (;;) {
            try {
                fs.closeSync(fs.openSync(this.lockName, 'wx', 0o600));
                break;
            }
            catch (error: any) {
                if (error?.code !== 'EEXIST') {
                    throw error;
                }
            }

            try {
                if (this.lockIsStale()) {
                    fs.unlinkSync(this.lockName);
                    continue;
                }
            }
            catch {
                continue;
            }

            if (Date.now() > deadline) {
                throw new Error(`Timed out waiting for ${this.lockName}`);
            }
            await sleep(20);
        }

        try {
            return work();
        }
        finally {
            try { fs.unlinkSync(this.lockName); } catch { /* already gone */ }
        }
    }

    // Whether the lock was last refreshed long enough ago that its holder
    // has stopped. Throws when there is no lock.
    lockIsStale(): boolean {
        return Date.now() - fs.statSync(this.lockName).mtimeMs > LOCK_STALE_MS;
    }

    // Sets the lock's time to now, so a lock held through long work is not
    // taken for one whose holder stopped.
    protected refreshLock(): void {
        try {
            const now = new Date();
            fs.utimesSync(this.lockName, now, now);
        }
        catch {
            // The lock is gone; the rename below still replaces the log whole.
        }
    }

    // Appends records, holding the lock, and flushes them.
    private append(records: OwnedRecord[]): void {
        const before = this.read();
        const fd = fs.openSync(this.logName, 'a+', 0o600);
        let snapshot: Snapshot | null = before;

        try {
            const size = fs.fstatSync(fd).size;
            if (size > 0) {
                const last = Buffer.alloc(1);
                fs.readSync(fd, last, 0, 1, size - 1);
                if (last[0] !== 0x0a) {
                    // A record cut short: keep everything up to the last whole one.
                    const contents = fs.readFileSync(this.logName);
                    const end = contents.lastIndexOf(0x0a) + 1;
                    fs.ftruncateSync(fd, end);
                }
            }

            for (let start = 0; start < records.length; start += REWRITE_CHUNK) {
                fs.writeSync(fd, records.slice(start, start + REWRITE_CHUNK).map(line).join(''));
                this.refreshLock();
            }
            fs.fsyncSync(fd);
            this.refreshLock();

            const stat = fs.fstatSync(fd);
            if (before.size !== size) {
                snapshot = null;
            }
            else {
                for (const record of records) {
                    snapshot.records += 1;
                    apply(snapshot, record);
                }
                snapshot.ino = stat.ino;
                snapshot.size = stat.size;
                snapshot.mtimeMs = stat.mtimeMs;
            }
        }
        finally {
            fs.closeSync(fd);
        }

        this.snapshot = snapshot;
        if (snapshot) {
            this.compactIfWasteful(snapshot);
        }
    }

    private compactIfWasteful(snapshot: Snapshot): void {
        const dead = snapshot.records - snapshot.live - (snapshot.state ? 1 : 0);
        if (dead > snapshot.live) {
            this.rewrite(snapshot.state, snapshot.groups);
        }
    }

    // Writes the log anew with only the state and the live entries.
    private rewrite(state: OwnedState | null, groups: Map<string, Map<string, string>>): void {
        const parts: string[] = [];
        if (state) {
            parts.push(line({ state }));
        }
        for (const [prefix, group] of groups) {
            for (const [entry, value] of group) {
                parts.push(line({ add: [prefix, entry, value] }));
            }
        }

        const tmpName = `${this.logName}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
        let fd: number | null = null;
        try {
            fd = fs.openSync(tmpName, 'wx', 0o600);
            for (let start = 0; start < parts.length; start += REWRITE_CHUNK) {
                fs.writeSync(fd, parts.slice(start, start + REWRITE_CHUNK).join(''));
                this.refreshLock();
            }
            fs.fsyncSync(fd);
            fs.closeSync(fd);
            fd = null;
            this.refreshLock();
            fs.renameSync(tmpName, this.logName);
        }
        catch (error) {
            if (fd !== null) {
                try { fs.closeSync(fd); } catch { /* the write already failed */ }
            }
            try { fs.unlinkSync(tmpName); } catch { /* it may not exist */ }
            throw error;
        }

        if (process.platform !== 'win32') {
            const dir = fs.openSync(path.dirname(this.logName), 'r');
            try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
        }
        this.snapshot = null;
    }

    async getOwnedState(): Promise<OwnedState | null> {
        const state = this.read().state;
        return state ? { ...state } : null;
    }

    async setOwnedState(state: OwnedState): Promise<void> {
        await this.locked(() => this.append([{ state: { fingerprint: state.fingerprint, complete: state.complete } }]));
    }

    async addOwned(entries: OwnedEntry[]): Promise<void> {
        await this.locked(() => {
            const snapshot = this.read();
            const records: OwnedRecord[] = [];
            const seen = new Set<string>();
            for (const { prefix, entry, value } of entries) {
                const key = `${prefix}/${entry}`;
                if (!snapshot.groups.get(prefix)?.has(entry) && !seen.has(key)) {
                    seen.add(key);
                    records.push({ add: [prefix, entry, value] });
                }
            }
            if (records.length > 0) {
                this.append(records);
            }
        });
    }

    async removeOwned(prefix: string, entries: string[]): Promise<void> {
        await this.locked(() => {
            const group = this.read().groups.get(prefix);
            const records: OwnedRecord[] = entries
                .filter(entry => group?.has(entry))
                .map(entry => ({ remove: [prefix, entry] }));
            if (records.length > 0) {
                this.append(records);
            }
        });
    }

    async listOwned(prefix: string): Promise<OwnedEntry[]> {
        const group = this.read().groups.get(prefix);
        return group ? Array.from(group, ([entry, value]) => ({ prefix, entry, value })) : [];
    }

    async listOwnedPrefixes(): Promise<string[]> {
        return Array.from(this.read().groups.keys());
    }

    async removeOwnedPrefix(prefix: string): Promise<void> {
        await this.locked(() => {
            if (this.read().groups.has(prefix)) {
                this.append([{ drop: prefix }]);
            }
        });
    }

    async clearOwned(state: OwnedState): Promise<void> {
        await this.locked(() => this.rewrite({ fingerprint: state.fingerprint, complete: state.complete }, new Map()));
    }
}
