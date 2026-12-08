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

export type Drafts = Record<string, Draft>;

// Removes the drafts this browser keeps for a user.
export function forgetDrafts(reader: string): void {
    try {
        localStorage.removeItem(DRAFTS + reader);
    }
    catch {
        // Nothing is kept in a browser that keeps nothing.
    }
}

// What this browser keeps: the drafts, and the time each draft it removed had
// been changed at, until the service has the removal too.
type Local = KeptDrafts;

const time = (value: string | undefined) => (value === undefined ? -Infinity : Date.parse(value));

const later = (one: Draft | undefined, other: Draft | undefined) =>
    (!one ? other : !other ? one : time(other.updated) > time(one.updated) ? other : one);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function readLocal(reader: string): Local {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(DRAFTS + reader) ?? 'null');

        return {
            drafts: isRecord(stored) && isRecord(stored.drafts) ? stored.drafts as Drafts : {},
            removed: isRecord(stored) && isRecord(stored.removed) ? stored.removed as Record<string, string> : {},
        };
    }
    catch {
        return { drafts: {}, removed: {} };
    }
}

function writeLocal(reader: string, local: Local): void {
    try {
        if (Object.keys(local.drafts).length === 0 && Object.keys(local.removed).length === 0) {
            localStorage.removeItem(DRAFTS + reader);
        }
        else {
            localStorage.setItem(DRAFTS + reader, JSON.stringify(local));
        }
    }
    catch {
        // A browser that keeps nothing, or no more, still sends drafts to the service.
    }
}

// The drafts of two copies, each the one changed later, without those either
// copy removed when it had been changed no later than that, and the removals
// of both, each the later.
export function mergeDrafts(one: Local, other: Local): Local {
    const removed: Record<string, string> = { ...one.removed };

    for (const [key, at] of Object.entries(other.removed)) {
        if (time(at) > time(removed[key])) {
            removed[key] = at;
        }
    }

    const drafts: Drafts = {};

    for (const key of new Set([...Object.keys(one.drafts), ...Object.keys(other.drafts)])) {
        const draft = later(one.drafts[key], other.drafts[key]);

        if (draft && time(draft.updated) > time(removed[key])) {
            drafts[key] = draft;
        }
    }

    return { drafts, removed };
}

export interface DraftStore {
    // The draft kept under a key.
    draftOf(key: string): Draft | undefined;
    // The keys of every draft kept.
    keys(): string[];
    // Keeps what a composer holds. A blank one removes the draft.
    keep(key: string, fields: Record<string, unknown>, blank: boolean, version?: string): void;
    // Removes the draft kept under a key.
    discard(key: string): void;
    // Sends what has not been sent, waits for the answers, and gives whether
    // the service has everything.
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

// The user's drafts: those this browser kept and those the service keeps,
// which `stored` holds (undefined where they could not be read). Nothing is
// kept for a visitor (`sending` false).
//
// Every tab of the browser shares what it keeps: each change is made to what
// is stored as it is then, and another tab's changes are read when they are
// made, so that one tab does not write over what another kept.
export function useDrafts(api: Api, stored: KeptDrafts | undefined, reader: string, sending: boolean): DraftStore {
    const local = useRef<Local | undefined>(undefined);
    // The keys whose drafts are not sent yet, and the removals not sent yet.
    const unsent = useRef(new Set<string>());
    const unremoved = useRef(new Set<string>());
    const inFlight = useRef(new Set<Promise<void>>());
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // Changes what this browser keeps, as it is stored now.
    const change = useCallback((how: (now: Local) => void) => {
        const now = readLocal(reader);

        how(now);
        writeLocal(reader, now);
        local.current = now;
    }, [reader]);

    if (sending && !local.current) {
        const kept = readLocal(reader);
        const service = stored ?? { drafts: {}, removed: {} };
        const merged = mergeDrafts(kept, service);

        // What this browser holds that the service does not is sent, and so
        // is each removal the service may not have had.
        for (const [key, draft] of Object.entries(merged.drafts)) {
            if (!stored || later(service.drafts[key], draft) !== service.drafts[key]) {
                unsent.current.add(key);
            }
        }
        for (const [key, at] of Object.entries(kept.removed)) {
            if (time(at) > time(service.removed[key])) {
                unremoved.current.add(key);
            }
        }
        // The service's removals need not be kept here.
        local.current = {
            drafts: merged.drafts,
            removed: Object.fromEntries([...unremoved.current].map(key => [key, kept.removed[key]])),
        };
        writeLocal(reader, local.current);
    }

    const track = useCallback((work: Promise<void>) => {
        inFlight.current.add(work);
        void work.finally(() => inFlight.current.delete(work));
    }, []);

    const send = useCallback((leaving = false) => {
        clearTimeout(timer.current);
        timer.current = undefined;
        if (!local.current) {
            return Promise.resolve();
        }
        for (const key of unremoved.current) {
            const before = local.current.removed[key];

            unremoved.current.delete(key);
            if (before === undefined) {
                continue;
            }
            track(api.removeDraft(key, before).then(
                () => change(now => {
                    if (now.removed[key] === before) {
                        delete now.removed[key];
                    }
                }),
                // Sent again with the next change.
                () => { unremoved.current.add(key); },
            ));
        }
        for (const key of unsent.current) {
            const draft = local.current.drafts[key];

            unsent.current.delete(key);
            if (!draft) {
                continue;
            }
            track(api.saveDraft(key, draft, leaving).then(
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
                    else if (time(answer.updated) > time(draft.updated)) {
                        now.drafts[key] = answer;
                    }
                }),
                () => { if (local.current?.drafts[key]) unsent.current.add(key); },
            ));
        }

        return Promise.all(inFlight.current).then(() => undefined);
    }, [api, change, track]);

    const schedule = useCallback(() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => void send(), DRAFT_WRITE_MS);
    }, [send]);

    // What was not sent when the page loaded is sent soon after.
    useEffect(() => {
        if (unsent.current.size > 0 || unremoved.current.size > 0) {
            schedule();
        }
    }, [schedule]);

    useEffect(() => {
        const hidden = () => {
            if (document.visibilityState === 'hidden') {
                void send(true);
            }
        };
        const leaving = () => void send(true);
        // Another tab's changes.
        const changed = (event: StorageEvent) => {
            if (event.key === DRAFTS + reader && local.current) {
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

    const draftOf = useCallback((key: string) => local.current?.drafts[key], []);
    const keys = useCallback(() => Object.keys(local.current?.drafts ?? {}), []);

    const discard = useCallback((key: string) => {
        const draft = local.current?.drafts[key];

        if (!draft) {
            return;
        }
        change(now => {
            delete now.drafts[key];
            if (time(draft.updated) > time(now.removed[key])) {
                now.removed[key] = draft.updated;
            }
        });
        unsent.current.delete(key);
        unremoved.current.add(key);
        void send();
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
        unsent.current.add(key);
        schedule();
    }, [change, discard, schedule]);

    const flush = useCallback(async () => {
        await send();

        return unsent.current.size === 0 && unremoved.current.size === 0;
    }, [send]);

    return useMemo(() => (sending ? { draftOf, keys, keep, discard, flush } : NONE), [sending, draftOf, keys, keep, discard, flush]);
}

// A composer's draft: what it starts from, and how it keeps what it holds.
// `key` undefined keeps nothing.
export function useDraft(key: string | undefined) {
    const store = useDraftStore();
    const [initial] = useState(() => (key ? store.draftOf(key) : undefined));

    return {
        initial,
        keep: (fields: Record<string, unknown>, blank: boolean, version?: string) => { if (key) store.keep(key, fields, blank, version); },
        discard: () => { if (key) store.discard(key); },
    };
}
