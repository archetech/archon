import express from 'express';
import type { Request, Response, NextFunction, Router } from 'express';
import { groupMembers } from '@didcid/memeplex';
import { KINDS, preferenceProblem } from './registries.js';
import type { PreferenceStore, Preferences } from './registries.js';

// The routes of the page for the site's admins, all under `/admin/`. An admin
// is a DID listed in `ARCHON_MEMEPOOL_ADMINS` who has signed in like any user.
// Every other caller, signed in or not, gets 403.
//
// The site's block lists are Archon groups. Changing a group takes its owner's
// key, so the service changes only a list that its own identity owns: the first
// list in `ARCHON_MEMEPLEX_BLOCKLISTS` that it controls. When none of them is
// its own, the service can create one, which it keeps under the alias
// `blocklist` in its wallet. That list is applied only once an operator adds it
// to `ARCHON_MEMEPLEX_BLOCKLISTS`, which the indexer reads too, and restarts both.

// The part of a Keymaster that the admin routes use. Groups are created and
// changed as the Keymaster's current identity, which is the service's.
export interface AdminKeymaster {
    resolveDID(did: string): Promise<{
        didDocument?: { controller?: string };
        didDocumentData?: unknown;
        didDocumentRegistration?: { type?: string };
        didDocumentMetadata?: { deactivated?: boolean };
    }>;
    createGroup(name: string, options?: { registry?: string; alias?: string }): Promise<string>;
    addGroupMember(groupId: string, memberId: string): Promise<boolean>;
    removeGroupMember(groupId: string, memberId: string): Promise<boolean>;
    getAlias(alias: string): Promise<string | null>;
    listAliases(): Promise<Record<string, string>>;
    exportEncryptedWallet(): Promise<unknown>;
}

export interface AdminOptions {
    // The DIDs of the site's admins. With none, every admin route answers 403.
    admins: string[];
    keymaster: AdminKeymaster;
    // The block lists the site applies, as configured.
    blocklists: string[];
    // The registry a block list the service creates is on. Defaults to
    // `hyperswarm`, where a change is fast and costs nothing.
    registry?: string;
    // Whether the indexer is ready. Without it the site has no indexer.
    indexer?: { ready(): Promise<boolean> };
}

// One request the service answered with a server error.
export interface Failure {
    time: string;
    method: string;
    route: string;
    status: number;
}

// The most recent requests answered with a server error, in memory since the
// service started. Each entry holds the route pattern, never the path, so no
// DID, body or cookie is kept.
export class FailureLog {
    static readonly LIMIT = 50;
    private readonly held: Failure[] = [];

    add(failure: Failure): void {
        this.held.push(failure);
        if (this.held.length > FailureLog.LIMIT) {
            this.held.splice(0, this.held.length - FailureLog.LIMIT);
        }
    }

    // Newest first.
    list(): Failure[] {
        return [...this.held].reverse();
    }
}

// A signed-in session as the admin page lists it.
export interface SessionView {
    id: string;
    did: string;
    started: string;
    used: string;
    current: boolean;
}

// What the rest of the service gives the admin routes.
export interface AdminContext extends AdminOptions {
    // The DID signed in with the request's session cookie, if any.
    userOf(req: Request): string | undefined;
    // The sessions held, with the request's own marked.
    sessions(req: Request): SessionView[];
    // Ends a session by its ID. Returns whether there was one, and whether it
    // was the request's own.
    endSession(req: Request, res: Response, id: string): Promise<{ ended: boolean; self: boolean }>;
    // Images and files the node stored in the last hour and how many users
    // stored them; how many users have reached their hourly limit, which
    // counts failed attempts too; and that limit.
    uploads(): { stored: number; users: number; atLimit: number; perUser: number };
    did(): Promise<string>;
    registries(): Promise<string[]>;
    // The registry the admin prefers for each kind of object.
    preferences: PreferenceStore;
    version: { version: string; commit: string };
    failures: FailureLog;
    settings: {
        feed?: string;
        featured?: string[];
        labellers?: string[];
        publicURL?: string;
        walletURL?: string;
    };
    isDid(did: string): boolean;
}

// The alias of the block list the service created, in its own wallet.
export const BLOCKLIST_ALIAS = 'blocklist';
// The prefix of the alias of each user's settings vault (`settingsAlias` in feeds.ts).
const SETTINGS_ALIAS = 'settings-';
// Milliseconds the indexer is given to say whether it is ready.
const INDEXER_WAIT = 3000;

type Admin = Request & { user: string };

export function adminRouter(context: AdminContext): Router {
    const { keymaster, admins, isDid } = context;
    const router = express.Router();

    router.use((req: Request, res: Response, next: NextFunction) => {
        const user = context.userOf(req);

        if (!user || !admins.includes(user)) {
            res.status(403).json({ error: 'for the site\'s admins only' });
            return;
        }
        (req as Admin).user = user;
        res.locals.base = req.baseUrl;
        next();
    });

    // A route whose failures to reach the node answer 502.
    const guarded = (handler: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response) => {
        try {
            await handler(req, res);
        }
        catch {
            res.status(502).json({ error: 'the node did not answer' });
        }
    };

    router.get('/status', guarded(async (_req, res) => {
        let indexer: 'none' | 'ready' | 'reading' | 'unreachable' = 'none';

        if (context.indexer) {
            let timer: ReturnType<typeof setTimeout> | undefined;

            try {
                const ready = await Promise.race([
                    context.indexer.ready(),
                    new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('timeout')), INDEXER_WAIT); }),
                ]);

                indexer = ready ? 'ready' : 'reading';
            }
            catch {
                indexer = 'unreachable';
            }
            finally {
                clearTimeout(timer);
            }
        }

        res.json({
            did: await context.did(),
            registries: await context.registries(),
            version: context.version,
            indexer,
            failures: context.failures.list(),
        });
    }));

    router.get('/settings', (_req, res) => {
        const { settings } = context;

        res.json({
            feed: settings.feed ?? '',
            featured: settings.featured ?? [],
            labellers: settings.labellers ?? [],
            blocklists: context.blocklists,
            publicURL: settings.publicURL ?? '',
            walletURL: settings.walletURL ?? '',
        });
    });

    // The registry for each kind of object: the kinds, the registries the node
    // supports that a grant may be on, and the admin's choice, which may name a
    // registry the node has since stopped supporting.
    router.get('/registries', guarded(async (_req, res) => {
        res.json({ kinds: KINDS, registries: await context.registries(), chosen: context.preferences.get() });
    }));

    // Replaces the whole choice. A kind left out has no preference.
    router.put('/registries', guarded(async (req, res) => {
        const chosen = (req.body as { chosen?: unknown } | undefined)?.chosen;
        const problem = preferenceProblem(chosen, await context.registries());

        if (problem) {
            res.status(400).json({ error: problem });
            return;
        }
        try {
            await context.preferences.set(chosen as Preferences);
        }
        catch {
            res.status(500).json({ error: 'the choice could not be saved' });
            return;
        }
        res.json({ chosen: context.preferences.get() });
    }));

    router.get('/use', guarded(async (_req, res) => {
        const aliases = await keymaster.listAliases();
        const wallet = JSON.stringify(await keymaster.exportEncryptedWallet());

        res.json({
            vaults: Object.keys(aliases).filter(alias => alias.startsWith(SETTINGS_ALIAS)).length,
            uploads: context.uploads(),
            wallet: { bytes: Buffer.byteLength(wallet, 'utf8'), aliases: Object.keys(aliases).length },
        });
    }));

    router.get('/sessions', (req, res) => {
        res.json(context.sessions(req));
    });

    router.delete('/sessions/:id', guarded(async (req, res) => {
        const { ended, self } = await context.endSession(req, res, String(req.params.id));

        if (!ended) {
            res.status(404).json({ error: 'no such session' });
            return;
        }
        res.json({ self });
    }));

    // The service's own block list: the first configured list it controls,
    // which is applied, or else the one it created, which is not yet applied.
    const own = async (): Promise<{ did: string; applied: boolean; members: string[] } | undefined> => {
        const service = await context.did();

        for (const did of context.blocklists) {
            const doc = await keymaster.resolveDID(did).catch(() => undefined);
            const members = doc && !doc.didDocumentMetadata?.deactivated ? groupMembers(doc.didDocumentData) : undefined;

            if (members && doc?.didDocument?.controller === service) {
                return { did, applied: true, members };
            }
        }

        const created = await keymaster.getAlias(BLOCKLIST_ALIAS);
        const doc = created ? await keymaster.resolveDID(created).catch(() => undefined) : undefined;
        const members = doc && !doc.didDocumentMetadata?.deactivated ? groupMembers(doc.didDocumentData) : undefined;

        return created && members && doc?.didDocument?.controller === service ? { did: created, applied: false, members } : undefined;
    };

    // Whether each member is an identity or an asset, such as a publication.
    const kinds = async (members: string[]): Promise<{ did: string; kind: 'agent' | 'asset' | 'unknown' }[]> => Promise.all(members.map(async did => {
        const type = await keymaster.resolveDID(did).then(doc => doc.didDocumentRegistration?.type).catch(() => undefined);

        return { did, kind: type === 'agent' || type === 'asset' ? type : 'unknown' };
    }));

    router.get('/blocklists', guarded(async (_req, res) => {
        const site = await own();
        const others = await Promise.all(context.blocklists.filter(did => did !== site?.did).map(async did => {
            try {
                const doc = await keymaster.resolveDID(did);
                const members = doc.didDocumentMetadata?.deactivated ? undefined : groupMembers(doc.didDocumentData);

                return members
                    ? { did, owner: doc.didDocument?.controller ?? '', members: members.length }
                    : { did, owner: doc.didDocument?.controller ?? '', error: 'not a group' };
            }
            catch {
                return { did, error: 'cannot be read' };
            }
        }));

        res.json({
            site: site ? { did: site.did, applied: site.applied, members: await kinds(site.members) } : null,
            others,
        });
    }));

    // Changes to the list, and its creation, one at a time. Keymaster reads a
    // group and writes it back, so two changes at once could lose one of them,
    // and it creates a group before it adds the alias, so two creations at
    // once would both find no list and make two.
    let queue: Promise<unknown> = Promise.resolve();
    const serial = <T>(change: () => Promise<T>): Promise<T> => {
        const done = queue.then(change);

        queue = done.catch(() => undefined);

        return done;
    };

    router.post('/blocklist', guarded(async (_req, res) => {
        const did = await serial(async () => (await own()
            ? undefined
            : keymaster.createGroup('Memepool block list', { registry: context.registry ?? 'hyperswarm', alias: BLOCKLIST_ALIAS })));

        if (!did) {
            res.status(409).json({ error: 'this site already has a block list' });
            return;
        }
        res.json({ did, applied: context.blocklists.includes(did) });
    }));

    // The DID in a request to block or unblock, or undefined after answering 400.
    const memberIn = (value: unknown, res: Response): string | undefined => {
        if (typeof value !== 'string' || !isDid(value)) {
            res.status(400).json({ error: 'expected a DID' });
            return undefined;
        }

        return value;
    };

    // Keymaster's refusal of a member, such as a DID that does not resolve,
    // is the request's to correct.
    const changing = async (res: Response, change: () => Promise<unknown>): Promise<void> => {
        try {
            // Keymaster answers false when the node did not take the update,
            // and the list is then as it was.
            if (await serial(change) === false) {
                res.status(502).json({ error: 'the node did not accept the change to the block list' });
                return;
            }
            res.json(true);
        }
        catch (error) {
            if (typeof (error as { type?: unknown }).type === 'string') {
                res.status(400).json({ error: 'the node refused that DID' });
                return;
            }
            throw error;
        }
    };

    router.post('/blocklist/members', guarded(async (req, res) => {
        const did = memberIn((req.body as { did?: unknown } | undefined)?.did, res);

        if (!did) {
            return;
        }

        const site = await own();

        if (!site) {
            res.status(404).json({ error: 'this site has no block list of its own' });
            return;
        }
        if (did === site.did) {
            res.status(400).json({ error: 'a block list cannot list itself' });
            return;
        }
        await changing(res, () => keymaster.addGroupMember(site.did, did));
    }));

    router.delete('/blocklist/members/:did', guarded(async (req, res) => {
        const did = memberIn(String(req.params.did), res);

        if (!did) {
            return;
        }

        const site = await own();

        if (!site) {
            res.status(404).json({ error: 'this site has no block list of its own' });
            return;
        }
        await changing(res, () => keymaster.removeGroupMember(site.did, did));
    }));

    return router;
}
