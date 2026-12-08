import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Api, Draft } from './api';

// What a user has written in a composer and not published is a draft, kept
// under the composer's key: `post`, `article` and `paper` for the timeline's
// composers, `reply:<DID>` for a reply to a publication and `edit:<DID>` for
// an edit of one. Each change is kept at once in this browser, under the
// user's DID, so a reload or a crash loses nothing, and is sent to the
// service, which keeps it in the user's settings vault, DRAFT_WRITE_MS after
// the last change, or as the page is hidden or closed. A draft is removed when
// what it holds is published, when the user discards it, and when it is
// emptied.

export const DRAFTS = 'memepool.drafts.';
export const DRAFT_WRITE_MS = 3000;

// Removes the drafts this browser keeps for a user.
export function forgetDrafts(reader: string): void {
    try {
        localStorage.removeItem(DRAFTS + reader);
    }
    catch {
        // Nothing is kept in a browser that keeps nothing.
    }
}

export type Drafts = Record<string, Draft>;

// What this browser keeps: the drafts, and the time each draft it removed had
// been changed at, until the service has removed it too, so that the copy at
// the service is not taken back.
interface Local {
    drafts: Drafts;
    removed: Record<string, string>;
}

const later = (one: Draft | undefined, other: Draft | undefined) =>
    (!one ? other : !other ? one : Date.parse(other.updated) > Date.parse(one.updated) ? other : one);

function readLocal(reader: string): Local {
    try {
        const stored: unknown = JSON.parse(localStorage.getItem(DRAFTS + reader) ?? 'null');
        const local = stored as Partial<Local> | null;

        return {
            drafts: typeof local?.drafts === 'object' && local.drafts !== null ? local.drafts : {},
            removed: typeof local?.removed === 'object' && local.removed !== null ? local.removed : {},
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

// The drafts this browser kept and those at the service, each the one changed
// later, without those this browser removed and the service still has.
export function mergeDrafts(local: Local, stored: Drafts): Drafts {
    const merged: Drafts = {};

    for (const key of new Set([...Object.keys(local.drafts), ...Object.keys(stored)])) {
        const draft = later(local.drafts[key], stored[key]);
        const removed = local.removed[key];

        if (draft && (removed === undefined || Date.parse(draft.updated) > Date.parse(removed))) {
            merged[key] = draft;
        }
    }

    return merged;
}

export interface DraftStore {
    // The draft kept under a key.
    draftOf(key: string): Draft | undefined;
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
    keep: () => undefined,
    discard: () => undefined,
    flush: async () => true,
};

export const DraftsContext = createContext<DraftStore>(NONE);

export const useDraftStore = () => useContext(DraftsContext);

// The user's drafts: those this browser kept and those the service keeps,
// which `stored` holds (undefined where they could not be read). Nothing is
// kept for a visitor (`sending` false).
export function useDrafts(api: Api, stored: Drafts | undefined, reader: string, sending: boolean): DraftStore {
    const local = useRef<Local | undefined>(undefined);
    // The keys whose drafts are not sent yet, and the removals not sent yet.
    const unsent = useRef(new Set<string>());
    const unremoved = useRef(new Set<string>());
    const inFlight = useRef(new Set<Promise<void>>());
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    if (sending && !local.current) {
        const kept = readLocal(reader);
        const drafts = mergeDrafts(kept, stored ?? {});

        // What this browser holds that the service does not is sent, and so
        // is each removal the service may not have had.
        for (const [key, draft] of Object.entries(drafts)) {
            if (!stored || later(stored[key], draft) !== stored[key]) {
                unsent.current.add(key);
            }
        }
        for (const key of Object.keys(kept.removed)) {
            unremoved.current.add(key);
        }
        local.current = { drafts, removed: kept.removed };
        writeLocal(reader, local.current);
    }

    const track = useCallback((work: Promise<void>) => {
        inFlight.current.add(work);
        void work.finally(() => inFlight.current.delete(work));
    }, []);

    const send = useCallback((leaving = false) => {
        clearTimeout(timer.current);
        timer.current = undefined;

        const held = local.current;

        if (!held) {
            return Promise.resolve();
        }
        for (const key of unremoved.current) {
            const before = held.removed[key];

            unremoved.current.delete(key);
            if (before === undefined) {
                continue;
            }
            track(api.removeDraft(key, before).then(
                () => {
                    if (held.removed[key] === before) {
                        delete held.removed[key];
                        writeLocal(reader, held);
                    }
                },
                // Sent again with the next change.
                () => { unremoved.current.add(key); },
            ));
        }
        for (const key of unsent.current) {
            const draft = held.drafts[key];

            unsent.current.delete(key);
            if (!draft) {
                continue;
            }
            track(api.saveDraft(key, draft, leaving).then(
                kept => {
                    // Another browser changed it later: this browser keeps that one.
                    if (held.drafts[key] === draft && Date.parse(kept.updated) > Date.parse(draft.updated)) {
                        held.drafts[key] = kept;
                        writeLocal(reader, held);
                    }
                },
                () => { if (held.drafts[key]) unsent.current.add(key); },
            ));
        }

        return Promise.all(inFlight.current).then(() => undefined);
    }, [api, reader, track]);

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

        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);

        return () => {
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            void send(true);
        };
    }, [send]);

    const draftOf = useCallback((key: string) => local.current?.drafts[key], []);

    const discard = useCallback((key: string) => {
        const held = local.current;
        const draft = held?.drafts[key];

        if (!held || !draft) {
            return;
        }
        delete held.drafts[key];
        held.removed[key] = draft.updated;
        writeLocal(reader, held);
        unsent.current.delete(key);
        unremoved.current.add(key);
        void send();
    }, [reader, send]);

    const keep = useCallback((key: string, fields: Record<string, unknown>, blank: boolean, version?: string) => {
        const held = local.current;

        if (!held) {
            return;
        }
        if (blank) {
            discard(key);
            return;
        }

        const now = held.drafts[key];

        if (now && JSON.stringify(now.fields) === JSON.stringify(fields) && now.version === version) {
            return;
        }
        held.drafts[key] = { fields, updated: new Date().toISOString(), ...(version !== undefined ? { version } : {}) };
        writeLocal(reader, held);
        unsent.current.add(key);
        schedule();
    }, [discard, reader, schedule]);

    const flush = useCallback(async () => {
        await send();

        return unsent.current.size === 0 && unremoved.current.size === 0;
    }, [send]);

    return useMemo(() => (sending ? { draftOf, keep, discard, flush } : NONE), [sending, draftOf, keep, discard, flush]);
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
