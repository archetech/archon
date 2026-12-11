import { readFile, rename, writeFile } from 'fs/promises';
import { join } from 'path';
import { PERMITTED_REGISTRIES } from '@didcid/memeplex';

// The registry the site's admin prefers for each kind of object. A new object
// of a kind goes under the user's grant on that registry where they have one,
// and under any grant that allows the kind otherwise. It is the service's own
// setting: no other service reads it, so a change applies to the next request.

// The kinds a preference can be set for, in the order the admin page lists them.
export const KINDS = ['post', 'paper', 'reply', 'rating', 'tag', 'feed', 'collection'] as const;

export type Preferences = Partial<Record<(typeof KINDS)[number], string>>;

// Where the choice is kept.
export interface PreferenceStore {
    get(): Preferences;
    set(preferences: Preferences): Promise<void>;
}

// Why a choice cannot be saved, or undefined when it can: each kind must be one
// of `KINDS` and each registry a permitted one the node supports.
export function preferenceProblem(chosen: unknown, supported: string[]): string | undefined {
    if (typeof chosen !== 'object' || chosen === null || Array.isArray(chosen)) {
        return 'the choice must be an object of kinds and registries';
    }
    for (const [kind, registry] of Object.entries(chosen)) {
        if (!(KINDS as readonly string[]).includes(kind)) {
            return `${kind} is not a kind of object`;
        }
        if (typeof registry !== 'string' || !(PERMITTED_REGISTRIES as readonly string[]).includes(registry)) {
            return `${String(registry)} is not a registry a grant may be on`;
        }
        if (!supported.includes(registry)) {
            return `this node does not support ${registry}`;
        }
    }

    return undefined;
}

// The preferences that apply now: those on a registry the node supports. One the
// node has stopped supporting is kept, and applies again when the node supports
// it again.
export function inEffect(preferences: Preferences, supported: string[]): Preferences {
    return Object.fromEntries(Object.entries(preferences).filter(([, registry]) => supported.includes(registry)));
}

export class MemoryPreferences implements PreferenceStore {
    constructor(private held: Preferences = {}) {}

    get(): Preferences {
        return { ...this.held };
    }

    async set(preferences: Preferences): Promise<void> {
        this.held = { ...preferences };
    }
}

// The choice kept in `registries.json` in the service's data directory. It is
// read once at start and written whole on each change, to a new file that then
// replaces the old one, so that a write cut short leaves the previous choice.
export class FilePreferences implements PreferenceStore {
    private held: Preferences = {};
    private readonly path: string;
    // Saves one at a time: two at once would write the same new file, and the
    // choice in memory could differ from the one on disk.
    private saving: Promise<unknown> = Promise.resolve();

    constructor(dataDir: string) {
        this.path = join(dataDir, 'registries.json');
    }

    // A file that is not there is no preference. One that cannot be read as a
    // choice stops the service, rather than leaving the admin's choice unused
    // without a word.
    async load(): Promise<void> {
        let text: string;

        try {
            text = await readFile(this.path, 'utf8');
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                return;
            }
            throw error;
        }

        const read = JSON.parse(text) as unknown;
        const problem = preferenceProblem(read, [...PERMITTED_REGISTRIES]);

        if (problem) {
            throw new Error(`Memepool: ${this.path} is not a choice of registries: ${problem}`);
        }
        this.held = read as Preferences;
    }

    get(): Preferences {
        return { ...this.held };
    }

    set(preferences: Preferences): Promise<void> {
        const saved = this.saving.then(async () => {
            const next = `${this.path}.new`;

            await writeFile(next, `${JSON.stringify(preferences, null, 2)}\n`);
            await rename(next, this.path);
            this.held = { ...preferences };
        });

        this.saving = saved.catch(() => undefined);

        return saved;
    }
}
