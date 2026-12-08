import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Api, Draft, KeptDrafts } from './api';

// What a user has written in a composer and not published is a draft, kept
// under the composer's key: `post`, `article` and `paper` for the timeline's
// composers, `<kind>:<relation>:<DID>` for one begun as a relation to a
// publication, `reply:<DID>` for a reply to a publication and `edit:<DID>`
// for an edit of one. Each change is kept at once in this browser, under the
// user's DID, so a reload or a crash loses nothing, and is sent to the
// service, which keeps it in the user's settings vault, DRAFT_WRITE_MS after
// the last change, or as the page is hidden or closed. A draft is removed when
// what it holds is published, when the user discards it, and when it is
// emptied.

export const DRAFTS = 'memepool.drafts.';
export const DRAFT_WRITE_MS = 3000;



// What this browser keeps: the drafts, each marked `sent` once the service
// has that revision, and the time each draft it removed had been changed at,
// until the service has the removal too. Every tab reads and writes the same
// copy, so what is not sent yet is known to every tab.
type Held = Draft & { sent?: true };

interface Local {
    drafts: Record<string, Held>;
    removed: Record<string, string>;
}

const time = (value: string | undefined) => (value === undefined ? -Infinity : Date.parse(value));

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readLocal(reader: string): Local {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(DRAFTS + reader) ?? 'null');

        return {
            drafts: isRecord(stored) && isRecord(stored.drafts) ? stored.drafts as Record<string, Held> : {},
            removed: isRecord(stored) && isRecord(stored.removed) ? stored.removed as Record<string, string> : {},
        };
    }
    catch {
        return { drafts: {}, removed: {} };
    }
}

// Removes from this browser the drafts the service has, as they are stored
// now: a draft another tab wrote since the last flush, and a removal the
// service has not had, are kept rather than lost.
export function forgetSent(reader: string): void {
    const now = readLocal(reader);

    writeLocal(reader, { drafts: Object.fromEntries(Object.entries(now.drafts).filter(([, draft]) => !draft.sent)), removed: now.removed });
}

// Writes what this browser keeps, and gives whether it was written.
function writeLocal(reader: string, local: Local): boolean {
    try {
        if (Object.keys(local.drafts).length === 0 && Object.keys(local.removed).length === 0) {
            localStorage.removeItem(DRAFTS + reader);
        }
        else {
            localStorage.setItem(DRAFTS + reader, JSON.stringify(local));
        }

        return true;
    }
    catch {
        return false;
    }
}

// The drafts of what this browser kept and what the service keeps, each the
// one changed later, without those either removed when it had been changed no
// later than that. A draft the service has is marked sent; removals the
// service has are not kept here.
export function mergeDrafts(local: Local, stored: KeptDrafts): Local {
    const drafts: Record<string, Held> = {};

    for (const key of new Set([...Object.keys(local.drafts), ...Object.keys(stored.drafts)])) {
        const mine = local.drafts[key];
        const theirs = stored.drafts[key];
        const removed = Math.max(time(local.removed[key]), time(stored.removed[key]));
        const draft: Held | undefined = theirs && (!mine || time(theirs.updated) >= time(mine.updated)) ? { ...theirs, sent: true } : mine;

        if (draft && time(draft.updated) > removed) {
            drafts[key] = draft;
        }
    }

    const removed = Object.fromEntries(Object.entries(local.removed).filter(([key, at]) => time(at) > time(stored.removed[key])));

    return { drafts, removed };
}

export interface DraftStore {
    // The draft kept under a key.
    draftOf(key: string): Draft | undefined;
    // The keys of every draft kept.
    keys(): string[];
    // Keeps what a composer holds. A blank one removes the draft.
    keep(key: string, fields: Record<string, unknown>, blank: boolean, version?: string): void;
    // Removes the draft kept under a key, or with `upTo`, only where it was
    // changed no later than that: a draft another tab changed since stays.
    discard(key: string, upTo?: string): void;
    // Sends what has not been sent, from any tab, waits for the answers, and
    // gives whether the service then has everything this browser keeps.
    flush(): Promise<boolean>;
}

// Where no drafts are kept, as for a visitor.
const NONE: DraftStore = {
    draftOf: () => undefined,
    keys: () => [],
    keep: () => undefined,
    discard: () => undefined,
    flush: async () => true,
};

export const DraftsContext = createContext<DraftStore>(NONE);

export const useDraftStore = () => useContext(DraftsContext);

const plain = ({ sent: _sent, ...draft }: Held): Draft => draft;

// The user's drafts: those this browser kept and those the service keeps,
// which `stored` holds (undefined where they could not be read). Nothing is
// kept for a visitor (`sending` false).
//
// Every tab of the browser shares what it keeps: each change is made to what
// is stored as it is then, and another tab's changes are read when they are
// made, so that one tab does not write over what another kept. Where the
// browser stops storing, what this tab holds is what counts.
export function useDrafts(api: Api, stored: KeptDrafts | undefined, reader: string, sending: boolean): DraftStore {
    const local = useRef<Local | undefined>(undefined);
    // Whether the last write to localStorage worked.
    const storing = useRef(true);
    // The revisions and removals this tab is sending.
    const sendingNow = useRef(new Set<string>());
    const inFlight = useRef(new Set<Promise<void>>());
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // Changes what this browser keeps, as it is stored now.
    const change = useCallback((how: (now: Local) => void) => {
        const now = storing.current || !local.current ? readLocal(reader) : structuredClone(local.current);

        how(now);
        storing.current = writeLocal(reader, now);
        local.current = now;
    }, [reader]);

    if (sending && !local.current) {
        local.current = mergeDrafts(readLocal(reader), stored ?? { drafts: {}, removed: {} });
        if (!stored) {
            // Nothing is known of what the service has, so everything is sent.
            for (const draft of Object.values(local.current.drafts)) {
                delete draft.sent;
            }
        }
        storing.current = writeLocal(reader, local.current);
    }

    const track = useCallback((key: string, work: Promise<void>) => {
        sendingNow.current.add(key);
        inFlight.current.add(work);
        void work.finally(() => {
            inFlight.current.delete(work);
            sendingNow.current.delete(key);
        });
    }, []);

    // Whether anything this browser keeps is not at the service.
    const unsent = useCallback(() => {
        const now = storing.current ? readLocal(reader) : local.current;

        return Boolean(now && (Object.keys(now.removed).length > 0 || Object.values(now.drafts).some(each => !each.sent)));
    }, [reader]);

    const send = useCallback((leaving = false) => {
        clearTimeout(timer.current);
        timer.current = undefined;
        if (!local.current) {
            return Promise.resolve();
        }
        if (storing.current) {
            local.current = readLocal(reader);
        }
        for (const [key, before] of Object.entries(local.current.removed)) {
            const id = `remove ${key} ${before}`;

            if (sendingNow.current.has(id)) {
                continue;
            }
            track(id, api.removeDraft(key, before, reader, leaving).then(
                () => change(now => {
                    if (now.removed[key] === before) {
                        delete now.removed[key];
                    }
                }),
                // Sent again with the next change.
                () => undefined,
            ));
        }
        for (const [key, draft] of Object.entries(local.current.drafts)) {
            const id = `save ${key} ${draft.updated}`;

            if (draft.sent || sendingNow.current.has(id)) {
                continue;
            }
            track(id, api.saveDraft(key, plain(draft), reader, leaving).then(
                answer => change(now => {
                    const held = now.drafts[key];

                    if (!held || time(held.updated) > time(draft.updated)) {
                        return;
                    }
                    // The draft was removed elsewhere: this copy of it goes too.
                    if ('removed' in answer) {
                        delete now.drafts[key];
                    }
                    // Another browser changed it later: this browser keeps that one.
                    else {
                        now.drafts[key] = { ...(time(answer.updated) > time(draft.updated) ? answer : held), sent: true };
                    }
                }),
                () => undefined,
            ));
        }

        return Promise.all(inFlight.current).then(() => undefined);
    }, [api, change, reader, track]);

    const schedule = useCallback(() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void send(), DRAFT_WRITE_MS);
    }, [send]);

    // What was not sent when the page loaded is sent soon after.
    useEffect(() => {
        if (unsent()) {
            schedule();
        }
    }, [schedule, unsent]);

    useEffect(() => {
        const hidden = () => {
            if (document.visibilityState === 'hidden') {
                void send(true);
            }
        };
        const leaving = () => void send(true);
        // Another tab's changes.
        const changed = (event: StorageEvent) => {
            if (event.key === DRAFTS + reader && local.current && storing.current) {
                local.current = readLocal(reader);
            }
        };

        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);
        window.addEventListener('storage', changed);

        return () => {
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            window.removeEventListener('storage', changed);
            void send(true);
        };
    }, [send, reader]);

    const draftOf = useCallback((key: string): Draft | undefined => {
        const draft = local.current?.drafts[key];

        return draft && plain(draft);
    }, []);
    const keys = useCallback(() => Object.keys(local.current?.drafts ?? {}), []);

    const discard = useCallback((key: string, upTo?: string) => {
        let removed = false;

        change(now => {
            const draft = now.drafts[key];

            if (!draft || (upTo !== undefined && time(draft.updated) > time(upTo))) {
                return;
            }
            delete now.drafts[key];
            if (time(draft.updated) > time(now.removed[key])) {
                now.removed[key] = draft.updated;
            }
            removed = true;
        });
        if (removed) {
            void send();
        }
    }, [change, send]);

    const keep = useCallback((key: string, fields: Record<string, unknown>, blank: boolean, version?: string) => {
        if (!local.current) {
            return;
        }
        if (blank) {
            discard(key);
            return;
        }

        const now = local.current.drafts[key];

        if (now && JSON.stringify(now.fields) === JSON.stringify(fields) && now.version === version) {
            return;
        }

        const draft = { fields, updated: new Date().toISOString(), ...(version !== undefined ? { version } : {}) };

        change(held => { held.drafts[key] = draft; });
        schedule();
    }, [change, discard, schedule]);

    // A change made while this runs is sent too, until nothing is left or a
    // request fails.
    const flush = useCallback(async () => {
        for (let round = 0; round < 3 && unsent(); round++) {
            await send();
        }

        return !unsent();
    }, [send, unsent]);

    return useMemo(() => (sending ? { draftOf, keys, keep, discard, flush } : NONE), [sending, draftOf, keys, keep, discard, flush]);
}

// A composer's draft: what it starts from, and how it keeps what it holds.
// `key` undefined keeps nothing. The composer removes only a revision it
// started from or kept itself, so that publishing, emptying or discarding
// what one tab holds does not remove what another tab wrote since.
export function useDraft(key: string | undefined) {
    const store = useDraftStore();
    const [initial] = useState(() => (key ? store.draftOf(key) : undefined));
    // The last revision this composer started from or kept.
    const mine = useRef(initial?.updated);

    return {
        initial,
        keep: (fields: Record<string, unknown>, blank: boolean, version?: string) => {
            if (!key) {
                return;
            }
            if (blank) {
                if (mine.current) {
                    store.discard(key, mine.current);
                }
                mine.current = undefined;
                return;
            }
            store.keep(key, fields, false, version);
            mine.current = store.draftOf(key)?.updated;
        },
        discard: () => {
            if (key && mine.current) {
                store.discard(key, mine.current);
            }
            mine.current = undefined;
        },
    };
}
