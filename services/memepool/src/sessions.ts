import { createHash, randomBytes } from 'node:crypto';
import { readFile, rename, writeFile } from 'fs/promises';
import { join } from 'path';

// A user's session, kept by the SHA-256 of its token, never by the token, so
// that a copy of the store cannot be used to sign in.
export interface SessionRecord {
    user: string;
    // Names the session on the admin page. It is not its token.
    id: string;
    started: number;
    used: number;
    // When it ends unless it is used before then.
    ends: number;
}

// Where sessions are kept: what was kept when the service started, and the
// whole set, written again after each change.
export interface SessionStore {
    loaded(): [string, SessionRecord][];
    save(sessions: [string, SessionRecord][]): Promise<void>;
}

// Sessions kept for as long as the store is, which tests rebuild a router over
// to stand for a restart.
export class MemorySessionStore implements SessionStore {
    private held: [string, SessionRecord][] = [];

    loaded(): [string, SessionRecord][] {
        return this.held.map(([key, session]) => [key, { ...session }]);
    }

    async save(sessions: [string, SessionRecord][]): Promise<void> {
        this.held = sessions.map(([key, session]) => [key, { ...session }]);
    }
}

const isRecord = (value: unknown): value is SessionRecord => {
    const session = value as SessionRecord;

    return typeof value === 'object' && value !== null
        && typeof session.user === 'string' && typeof session.id === 'string'
        && [session.started, session.used, session.ends].every(Number.isFinite);
};

// Sessions kept in `sessions.json` in the service's data directory, so that a
// restart or a new container signs nobody out. It is read once at start and
// written whole on each change, to a new file readable only by the service's
// user that then replaces the old one, so that a write cut short leaves the
// sessions as they were.
export class FileSessionStore implements SessionStore {
    private held: [string, SessionRecord][] = [];
    private readonly path: string;
    // Saves one at a time: two at once would write the same new file.
    private saving: Promise<unknown> = Promise.resolve();

    constructor(dataDir: string) {
        this.path = join(dataDir, 'sessions.json');
    }

    // A file that is not there holds no sessions. One that cannot be read as
    // sessions stops the service, as a choice of registries that cannot be
    // read does.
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

        if (!Array.isArray(read) || !read.every(each => Array.isArray(each) && each.length === 2 && typeof each[0] === 'string' && isRecord(each[1]))) {
            throw new Error(`Memepool: ${this.path} is not a list of sessions`);
        }
        this.held = read as [string, SessionRecord][];
    }

    loaded(): [string, SessionRecord][] {
        return this.held;
    }

    save(sessions: [string, SessionRecord][]): Promise<void> {
        const text = `${JSON.stringify(sessions)}\n`;
        const saved = this.saving.then(async () => {
            const next = `${this.path}.new`;

            await writeFile(next, text, { mode: 0o600 });
            await rename(next, this.path);
        });

        this.saving = saved.catch(() => undefined);

        return saved;
    }
}

// The key a session is kept by: the SHA-256 of its token.
export const sessionKey = (token: string) => createHash('sha256').update(token).digest('base64url');

// The sessions of signed-in users. A session ends when it has not been used
// for `idle`, and in any case `longest` after it started. Use moves its end
// on, once less than half of `idle` is left, so that a session in use is
// written to the store about once in each half of `idle` and not on every
// request.
//
// Starting and ending a session are saved at once, and each resolves only
// when the store has them, so that a session the user ended is not answered
// for as ended and then brought back by a restart. Moving an end on is saved
// after `delay`, together with whatever else moved by then, unless the
// earlier end is no more than `delay` away; a restart before the save keeps
// the earlier end, which is then still ahead.
export class Sessions {
    private readonly held = new Map<string, SessionRecord>();
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(
        private readonly store: SessionStore,
        private readonly idle: number,
        private readonly longest: number,
        private readonly now: () => number,
        private readonly delay: number,
        private readonly most: number,
        private readonly failed: (error: unknown) => void,
    ) {
        for (const [key, session] of store.loaded()) {
            if (session.ends > now()) {
                this.held.set(key, { ...session });
            }
        }
    }

    // Starts a session for `user` and gives its token once it is saved. A
    // session that cannot be saved is not started.
    async start(user: string): Promise<string> {
        const token = randomBytes(32).toString('base64url');
        const at = this.now();

        this.prune();
        if (this.held.size >= this.most) {
            this.held.delete(this.held.keys().next().value as string);
        }
        const key = sessionKey(token);

        this.held.set(key, {
            user,
            id: randomBytes(12).toString('base64url'),
            started: at,
            used: at,
            ends: Math.min(at + this.idle, at + this.longest),
        });

        try {
            await this.saveNow();
        }
        catch (error) {
            this.held.delete(key);
            throw error;
        }

        return token;
    }

    // The user a token is a session of, which marks it as used and moves its
    // end on, or nothing where it is no session or has ended.
    use(token: string): string | undefined {
        const key = sessionKey(token);
        const session = this.held.get(key);
        const at = this.now();

        if (!session) {
            return undefined;
        }
        if (session.ends <= at) {
            this.held.delete(key);
            this.saveNow().catch(this.failed);
            return undefined;
        }

        session.used = at;
        if (session.ends - at < this.idle / 2) {
            const ends = Math.min(at + this.idle, session.started + this.longest);

            if (ends > session.ends) {
                const soon = session.ends - at <= this.delay;

                session.ends = ends;
                if (soon) {
                    this.saveNow().catch(this.failed);
                }
                else {
                    this.saveLater();
                }
            }
        }

        return session.user;
    }

    // Ends the session with a key, and says, once that is saved, whether
    // there was one.
    async end(key: string): Promise<boolean> {
        const had = this.held.delete(key);

        if (had) {
            await this.saveNow();
        }

        return had;
    }

    // Ends every session of a user, and gives their keys once that is saved.
    async endAll(user: string): Promise<string[]> {
        const ended = [...this.held].filter(([, session]) => session.user === user).map(([key]) => key);

        ended.forEach(key => this.held.delete(key));
        if (ended.length > 0) {
            await this.saveNow();
        }

        return ended;
    }

    // The sessions that have not ended, by key.
    entries(): [string, SessionRecord][] {
        const at = this.now();

        return [...this.held].filter(([, session]) => session.ends > at);
    }

    private prune() {
        const at = this.now();

        for (const [key, session] of this.held) {
            if (session.ends <= at) {
                this.held.delete(key);
            }
        }
    }

    private saveNow(): Promise<void> {
        if (this.timer !== undefined) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        this.prune();

        return this.store.save([...this.held].map(([key, session]) => [key, { ...session }]));
    }

    private saveLater() {
        if (this.delay <= 0) {
            this.saveNow().catch(this.failed);
            return;
        }
        if (this.timer === undefined) {
            this.timer = setTimeout(() => {
                this.timer = undefined;
                this.saveNow().catch(this.failed);
            }, this.delay);
            this.timer.unref?.();
        }
    }
}
