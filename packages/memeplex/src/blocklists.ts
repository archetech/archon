// Block lists a site applies: docs/plans/memepool-moderation.md, "Block lists,
// for a site".
//
// A block list is an Archon group: an asset whose data Keymaster writes as
// `{ name, group: { version: 2, members } }`, or in the older form
// `{ group: { name, members } }`. Its members are author DIDs and object DIDs.
// This module fetches nothing: whoever uses it passes a function that returns
// a group's current data from a Gatekeeper.

// The member DIDs of a group, given its asset's data, or undefined when the
// data is not a group. Members that are not strings are ignored. A member that
// is itself a group is not expanded.
export function groupMembers(data: unknown): string[] | undefined {
    const group = data && typeof data === 'object' && !Array.isArray(data) ? (data as { group?: unknown }).group : undefined;

    if (!group || typeof group !== 'object' || Array.isArray(group)) {
        return undefined;
    }

    const { version, name, members } = group as { version?: unknown; name?: unknown; members?: unknown };

    if (!Array.isArray(members) || (version !== 2 && typeof name !== 'string')) {
        return undefined;
    }

    return members.filter((member): member is string => typeof member === 'string');
}

// Parses the `ARCHON_MEMEPLEX_BLOCKLISTS` setting: group DIDs separated by
// commas. Empty means no lists. Throws on an entry that is not a DID.
export function blocklistSetting(value: string | undefined, name = 'ARCHON_MEMEPLEX_BLOCKLISTS'): string[] {
    const listed = (value ?? '').split(',').map(each => each.trim()).filter(each => each !== '');

    for (const did of listed) {
        if (!/^did:[a-z0-9]+:[A-Za-z0-9._%-]{1,200}$/.test(did)) {
            throw new Error(`${name} must list group DIDs separated by commas, and "${did}" is not one`);
        }
    }

    return [...new Set(listed)];
}

export interface BlocklistOptions {
    // The group DIDs the site applies.
    lists: readonly string[];
    // Returns the current data of a group's asset, as a Gatekeeper resolves it.
    // A list whose read throws, or whose data is not a group, blocks nothing
    // until a later read succeeds.
    read(did: string): Promise<unknown>;
    // Called when a list becomes unreadable and when it is read again.
    log?(message: string): void;
}

// The block lists a site applies, and the set of DIDs they block between them.
export class Blocklists {
    readonly lists: readonly string[];
    // The members of each list as last read successfully.
    private members = new Map<string, string[]>();
    // The error of each list whose last read failed.
    private errors = new Map<string, string>();
    private union = new Set<string>();

    constructor(private readonly options: BlocklistOptions) {
        this.lists = [...new Set(options.lists)];
    }

    // The lists that have never been read successfully, or whose last read failed.
    get unread(): string[] {
        return this.lists.filter(did => !this.members.has(did) || this.errors.has(did));
    }

    // Reads the lists named, or every list. A DID that is not one of the lists
    // is ignored. A list that fails to read keeps the members of its last
    // successful read, if any. Returns whether the blocked set changed.
    async read(dids: Iterable<string> = this.lists): Promise<boolean> {
        const wanted = [...new Set(dids)].filter(did => this.lists.includes(did));
        const log = this.options.log ?? (() => undefined);

        for (const did of wanted) {
            let members: string[] | undefined;
            let error: string;

            try {
                members = groupMembers(await this.options.read(did));
                error = 'it is not a group';
            }
            catch (failure) {
                error = String(failure);
            }

            if (members) {
                if (this.errors.has(did) || !this.members.has(did)) {
                    log(`block list ${did}: ${members.length} members`);
                }
                this.errors.delete(did);
                this.members.set(did, members);
            }
            else {
                // Logged once for each new error, not at every retry.
                if (this.errors.get(did) !== error) {
                    log(`block list ${did} cannot be read: ${error}`);
                }
                this.errors.set(did, error);
            }
        }

        const union = new Set([...this.members.values()].flat());
        const changed = union.size !== this.union.size || [...union].some(did => !this.union.has(did));

        this.union = union;
        return changed;
    }

    // Whether a DID is on any list.
    has(did: string): boolean {
        return this.union.has(did);
    }

    // Every DID on any list.
    blocked(): Set<string> {
        return new Set(this.union);
    }
}
