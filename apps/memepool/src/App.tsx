import { createContext, Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { linkTo, pathOf, routeOf, TABS } from './route';
import type { Listing, Tab } from './route';
import type { MouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { QRCodeSVG } from 'qrcode.react';
import { COLLECTION_BYTES, COLLECTION_DEPTH, COLLECTION_ENTRIES, ENTRY_TITLE, FeedChanged, FeedConflict, MAX_RELATIONS, MOVE_LIMIT, RELATIONS, StillPublished } from './api';
import type { AdminBlocklists, AdminSettings, AdminStatus, Api, Coauthor, CollectionEntry, CollectionFields, ContentsEntry, EmbeddedFile, FeedDocument, FeedList, FeedLists, FileRef, Label, Me, MoveDestination, MoveRefusal, Moves, Person, PinnedPublication, Preferences, Preview, Publication, PublishedFeed, PublishedIn, PublishedOwn, Related, Relation, RelationEntry, Reply, Responses, Saved, Seen, SeenState, ZapInvoice } from './api';
import { ImageViewer } from './ImageViewer';
import Markdown, { Embeds, FileCard, MathLine, MathText, Thumbnail, ViewPdf, embedOf, embedsShown, pausePlaying, sized } from './Markdown';
import type { Embedding, Mark } from './Markdown';
import { exactText, offsetsIn, PASSAGE_LIMIT, passageAgain, passageIn } from './passage';
import type { Passage, PassageRange } from './passage';
import type { FindRoute } from './route';
import type { FoundAuthor } from './api';
import { plain, SITE, tabTitle } from './title';
import type { About } from './title';
import { DraftsContext, readDrafts, useDraft, useDraftStore, useDrafts } from './drafts';
import type { DraftRecord, DraftStatus, DraftStore } from './drafts';

// Memepool's pages. A reader signs in with a wallet, grants the service once,
// and then reads the authors they follow and publishes posts and replies.
//
// A signed-in user reads through one of their feeds, which the Memepool
// service keeps for them and publishes nowhere: who they follow, whose labels
// count and which labels hide a post. Before feeds were kept at the service,
// follows were kept in the browser under FOLLOWS; that key is read once, to
// make the user's first feed, and never written.

const FOLLOWS = 'memepool.follows';

// Where an identity's avatar is asked for.
const Avatars = createContext<((did: string) => string) | undefined>(undefined);

// The web wallet the site sends its users to, where it names one.
const Wallet = createContext<string | undefined>(undefined);

// The web wallet the service names in the page's head. Only an http or https
// address is taken; anything else is as if none were named.
function walletNamed(): string | undefined {
    const named = document.head.querySelector('meta[name="memepool:wallet"]')?.getAttribute('content');

    try {
        const address = new URL(named ?? '');

        return address.protocol === 'https:' || address.protocol === 'http:' ? address.href : undefined;
    }
    catch {
        return undefined;
    }
}

// The most authors the Memeplex indexer's timeline is asked for at once.
const TIMELINE_AUTHORS = 1000;

// The authors whose posts the landing page shows, as the service names them
// in the page's head. Only what looks like a DID is taken, and no more of
// them than the indexer's timeline takes.
function featuredNamed(): string[] {
    const named = document.head.querySelector('meta[name="memepool:featured"]')?.getAttribute('content') ?? '';

    return named.split(',').filter(each => /^did:\S+$/.test(each)).slice(0, TIMELINE_AUTHORS);
}

// What the indexer takes as a labeller's DID.
const LABELLER_DID = /^did:[a-z0-9]+:\S+$/;

// The site's default labellers, as the service names them in the page's head.
// Only what the indexer takes as a DID is used, each once, and no more of
// them than it takes.
function labellersNamed(): string[] {
    const named = document.head.querySelector('meta[name="memepool:labellers"]')?.getAttribute('content') ?? '';

    return [...new Set(named.split(',').filter(each => LABELLER_DID.test(each)))].slice(0, TIMELINE_AUTHORS);
}

// The site's default feed, the DID of a published feed, as the service names
// it in the page's head, or undefined where it names none or what it names is
// not a DID a feed can include.
function feedNamed(): string | undefined {
    const named = document.head.querySelector('meta[name="memepool:feed"]')?.getAttribute('content') ?? '';

    return FEED_DID.test(named) ? named : undefined;
}

// The web wallet's address with what a wallet link hands a wallet: a
// challenge or a grant request, which it takes as the same parameter.
function atWallet(wallet: string, link: string, kind: 'challenge' | 'grant'): string | undefined {
    let did: string | null;

    try {
        did = new URL(link).searchParams.get(kind);
    }
    catch {
        return undefined;
    }
    if (!did) {
        return undefined;
    }

    const address = new URL(wallet);

    address.searchParams.set(kind, did);

    return address.href;
}

// A link to a wallet, or to where to get one. It opens a tab of its own, since
// the page that asked goes on waiting for the wallet's answer.
const ToWallet = ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);

// What a page says under a wallet link, for when nothing opened it: a page
// cannot tell whether a wallet is installed, so it is said to everyone. The
// page on getting a wallet opens in a tab of its own, as the wallet does.
const OpenedNothing = () => (
    <p className="muted">
        Nothing opened? No wallet on this device took the link. <ToWallet href={pathOf({ wallet: true })}>Get a wallet</ToWallet>
    </p>
);

// A wallet link, and the same at the web wallet where the site names one.
function OpenIn({ link, kind }: { link: string; kind: 'challenge' | 'grant' }) {
    const wallet = useContext(Wallet);
    const web = wallet && atWallet(wallet, link, kind);

    return (
        <>
            <p><a href={link}>Open in your wallet</a></p>
            {web && <p><ToWallet href={web}>Open in the web wallet</ToWallet></p>}
            <OpenedNothing />
        </>
    );
}

// A number from a DID, the same each time, to tell one author's place from
// another's where neither has an avatar.
const hueOf = (did: string) => [...did].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 360, 7);

// An identity's avatar: the image it names, over a figure that shows where
// there is none, or none the service will serve.
function Picture({ did }: { did: string }) {
    const address = useContext(Avatars);
    const [missing, setMissing] = useState(false);
    const [loaded, setLoaded] = useState(false);

    return (
        <span className="avatar" aria-hidden="true" style={{ background: `hsl(${hueOf(did)} 35% 55%)` }}>
            <svg viewBox="0 0 24 24" focusable="false">
                <circle cx="12" cy="9" r="4" />
                <path d="M4 22c0-4.4 3.6-8 8-8s8 3.6 8 8z" />
            </svg>
            {address && !missing && (
                <img
                    src={address(did)}
                    alt=""
                    loading="lazy"
                    className={loaded ? 'loaded' : undefined}
                    onLoad={() => setLoaded(true)}
                    onError={() => setMissing(true)}
                />
            )}
        </span>
    );
}

// Who is asked what an identity says of itself. One answer serves every place
// an identity is shown.
const People = createContext<((did: string) => Promise<Person>) | undefined>(undefined);

function usePerson(did: string): Person {
    const ask = useContext(People);
    const [person, setPerson] = useState<{ did: string; found: Person }>({ did, found: {} });

    useEffect(() => {
        let current = true;

        if (did) {
            ask?.(did).then(found => { if (current) setPerson({ did, found }); }, () => undefined);
        }

        return () => { current = false; };
    }, [ask, did]);

    return person.did === did ? person.found : {};
}

// How a reader goes to an author's own posts.
const Visits = createContext<((did: string) => void) | undefined>(undefined);

// An identity as the pages name one: its avatar, the name it gives itself and
// its address, where it has them, and its DID, shortened. A name is a claim
// anyone can make, so the DID is always beside it: the DID is who wrote.
function Identity({ did }: { did: string }) {
    const { name, address } = usePerson(did);
    const visit = useContext(Visits);
    const shown = (
        <>
            <Picture key={did} did={did} />
            <span className="who">
                {(name || address) && (
                    <span className="called">
                        {name && <strong>{name}</strong>}
                        {address && <span className="address">{address}</span>}
                    </span>
                )}
                <span className="mono" title={did}>{short(did)}</span>
            </span>
        </>
    );

    // Where there is somewhere to go, an identity is the way to its posts.
    return visit
        ? <button type="button" className="identity visit" title="Posts by this author" onClick={() => visit(did)}>{shown}</button>
        : <span className="identity">{shown}</span>;
}

export const short = (did: string) => (did.length > 24 ? `${did.slice(0, 14)}…${did.slice(-6)}` : did);

// The most authors a badge's tooltip names.
const NAMED = 10;

// A tag or reaction with its count. Its tooltip says who applied it: each
// author's name with their shortened DID, since a name is only a claim. The
// names are fetched when the badge is first pointed at or focused, and the
// tooltip lists shortened DIDs until then. `waits` replaces the tooltip while
// the user's own tag is pending. With `onPress` the badge is a button.
function Badge({ authors, waits, className, label, pressed, disabled, onPress, children }: {
    authors: string[]; waits?: string; className: string; label?: string; pressed?: boolean; disabled?: boolean;
    onPress?: () => void; children: ReactNode;
}) {
    const ask = useContext(People);
    const [names, setNames] = useState<Record<string, string>>({});
    // The authors already asked about. The list can change while the badge stays mounted.
    const asked = useRef(new Set<string>());
    const shown = authors.slice(0, NAMED);
    const who = shown.map(did => (names[did] ? `${names[did]} (${short(did)})` : short(did))).join(', ')
        + (authors.length > shown.length ? ` and ${authors.length - shown.length} more` : '');
    const load = () => {
        if (!ask) {
            return;
        }
        for (const did of shown.filter(each => !asked.current.has(each))) {
            asked.current.add(did);
            ask(did).then(({ name }) => { if (name) setNames(now => ({ ...now, [did]: name })); }, () => undefined);
        }
    };
    const title = waits || who;

    return onPress
        ? (
            <button className={className} disabled={disabled} title={title} aria-label={label} aria-pressed={pressed} onClick={onPress} onMouseEnter={load} onFocus={load}>
                {children}
            </button>
        )
        : <span className={className} title={title} onMouseEnter={load}>{children}</span>;
}

function readFollows(): string[] {
    try {
        const stored = JSON.parse(localStorage.getItem(FOLLOWS) ?? '[]');

        return Array.isArray(stored) ? stored.filter(each => typeof each === 'string') : [];
    }
    catch {
        return [];
    }
}

// Who is reading, and how they block an author. `hides` holds the authors the
// current feed itself hides, and is undefined where its document is not held.
// `block` adds an author to the current feed's hides or removes them, and is
// undefined for a visitor, who blocks nobody.
interface Blocking {
    me: string;
    hides?: ReadonlySet<string>;
    block?: (did: string, on: boolean) => void;
}

const Blocks = createContext<Blocking>({ me: '' });

// The publications the signed-in user saved, newest first, and how one is
// saved or removed. `saved` is undefined until it is read and null where it
// could not be. Undefined for a visitor, who saves nothing.
interface Saving {
    saved: Saved[] | null | undefined;
    save: (did: string, on: boolean) => Promise<string | void>;
}

const Saves = createContext<Saving | undefined>(undefined);

// How many saved publications the page shows at first, and how many more each time.
const SAVED_PAGE = 20;

function useSaving(api: Api, signedIn: boolean): Saving | undefined {
    const [saved, setSaved] = useState<Saved[] | null | undefined>(undefined);

    useEffect(() => {
        if (!signedIn) {
            return undefined;
        }

        let current = true;

        api.saved().then(list => { if (current) setSaved(list); }, () => { if (current) setSaved(null); });

        return () => { current = false; };
    }, [api, signedIn]);

    // The change is applied to the list as it is then, not replaced by the
    // service's answer, so that an answer to an earlier change does not undo
    // a later one.
    const save = useCallback(async (did: string, on: boolean) => {
        try {
            const answer = await api.setSaved(did, on);
            const entry = answer.find(each => each.did === did);

            setSaved(list => {
                const others = (list ?? []).filter(each => each.did !== did);

                return on && entry ? [entry, ...others] : others;
            });
        }
        catch {
            return on ? 'Could not save this. Try again.' : 'Could not remove this from what you saved. Try again.';
        }
    }, [api]);

    return useMemo(() => (signedIn ? { saved, save } : undefined), [signedIn, saved, save]);
}

// An admin's way to block a DID on the whole site, where the site applies a
// block list of its own: the DIDs on it, and how one is added or removed. A
// change returns what to tell the admin when it fails. Undefined for anyone
// else, and where the site's own list is not applied yet.
interface SiteBlocking {
    members: ReadonlySet<string>;
    block: (did: string, on: boolean) => Promise<string | void>;
}

const SiteBlocks = createContext<SiteBlocking | undefined>(undefined);

// What the menu of an open post offers an admin for its author: Block on this
// site, or Unblock on this site. Nothing for the admin's own post.
const siteBlockItems = (site: SiteBlocking | undefined, author: string, me: string) => (site && author !== me
    ? [{
        label: site.members.has(author) ? 'Unblock on this site' : 'Block on this site',
        act: async () => {
            const on = !site.members.has(author);

            return (await site.block(author, on)) || (on ? 'Blocked on this site' : 'Unblocked on this site');
        },
    }]
    : []);

// The user's changes to the site's labellers, as the browser kept them per
// user before feeds were kept at the service: `{ added: [DID...], removed:
// [DID...] }`. They are read once, to make the user's first feed.
const LABELLERS = 'memepool.labellers.';

interface LabellerChoice {
    added: string[];
    removed: string[];
}

const NO_CHOICE: LabellerChoice = { added: [], removed: [] };

// Malformed or unreadable storage is read as no changes, and an entry that is
// not a DID is ignored.
function readLabellers(reader: string): LabellerChoice {
    if (!reader) {
        return NO_CHOICE;
    }
    try {
        const stored = JSON.parse(localStorage.getItem(LABELLERS + reader) ?? '{}') as Partial<Record<keyof LabellerChoice, unknown>> | null;
        const dids = (value: unknown) => (Array.isArray(value)
            ? [...new Set(value.filter((each): each is string => typeof each === 'string' && LABELLER_DID.test(each)))]
            : []);

        return stored && typeof stored === 'object' ? { added: dids(stored.added), removed: dids(stored.removed) } : NO_CHOICE;
    }
    catch {
        return NO_CHOICE;
    }
}

// The labellers in effect: the site's, less those the user removed, then the
// user's own additions, each once and no more than the indexer takes.
const labellersIn = (site: string[], choice: LabellerChoice): string[] =>
    [...new Set([...site.filter(did => !choice.removed.includes(did)), ...choice.added])].slice(0, TIMELINE_AUTHORS);

// The labels that collapse a publication for a visitor, who has no feed, and
// in a new feed. The indexer marks each label that is one of the labels a read
// names as hiding.
const DEFAULT_HIDE_LABELS = ['spam', 'nsfw'];

// What the Memepool service takes as a DID in a feed.
const FEED_DID = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/;
// An address (name@domain) the Memepool service looks up, in the same form the
// service accepts.
const AUTHOR_ADDRESS = /^[a-z0-9._+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
// The longest feed title the service takes, in code points.
const FEED_TITLE = 300;

const feedTitle = (title: string) => [...title.trim()].slice(0, FEED_TITLE).join('');

// What a site gives a new feed: its labellers, or its default feed, which a
// new feed includes. A site with a default feed names no labellers here.
interface SiteDefaults {
    labellers: string[];
    feed?: string;
}

// A new feed with the default hiding labels and the site's defaults: the
// site's feed included where it names one, and its labellers otherwise.
const emptyFeed = (title: string, site: SiteDefaults): FeedDocument => ({
    feed: 1,
    title,
    follows: [],
    hides: [],
    labellers: site.labellers.filter(did => FEED_DID.test(did)),
    hideLabels: [...DEFAULT_HIDE_LABELS],
    ...(site.feed ? { includes: [site.feed] } : {}),
});

// The user's first feed, "Home", made from what this browser kept for them
// before feeds were kept at the service: the follows, and the site's
// labellers with the user's changes. Where the site names a default feed,
// Home includes it and the labellers are only the user's own additions.
// Anything the service would refuse is left out.
function homeFeed(reader: string, site: SiteDefaults): FeedDocument {
    const follows = [...new Set(readFollows())].filter(did => did !== reader && FEED_DID.test(did));

    return {
        ...emptyFeed('Home', site),
        follows,
        labellers: labellersIn(site.labellers, readLabellers(reader)).filter(did => FEED_DID.test(did)),
    };
}

// The labels on a publication that collapse it for the user: labels the
// indexer marked as hiding, from someone else, on a publication that is not
// the user's own. A label on a passage collapses nothing, since hiding labels
// act on the whole version.
const collapsingLabels = (publication: Publication | undefined, me: string): Label[] =>
    (!publication?.labels || (me !== '' && publication.memeplex?.author === me)
        ? []
        : publication.labels.filter(each => each.hides === true && !each.passage && each.author !== me && each.tag !== PINNED));

// Labels as a line of text: each tag, and who applied it.
function LabelList({ labels }: { labels: Label[] }) {
    const byTag = new Map<string, string[]>();

    // One author may have put a label on several passages.
    for (const each of labels) {
        const authors = byTag.get(each.tag) ?? [];

        byTag.set(each.tag, authors.includes(each.author) ? authors : [...authors, each.author]);
    }

    return (
        <>
            {[...byTag].map(([tag, authors], at) => (
                <span key={tag} className="label">
                    {at > 0 && '; '}
                    <span className="tag">{tag}</span> by {authors.map((did, index) => (
                        <span key={did}>{index > 0 && ', '}<Identity did={did} /></span>
                    ))}
                </span>
            ))}
        </>
    );
}

// The labels on a publication, shown next to it. They hide nothing. Labels on
// passages are listed apart from those on the whole version, and say nothing
// of the passage: where the text is open, each is shown at its passage once
// the passage is checked.
function Labels({ publication }: { publication: Publication }) {
    // A `pinned` tag is its author's pin, which is no label.
    const labels = publication.labels?.filter(each => each.tag !== PINNED) ?? [];
    const whole = labels.filter(each => !each.passage);
    const passages = labels.filter(each => each.passage);

    return (
        <>
            {whole.length > 0 && <p className="muted note labels">Labelled <LabelList labels={whole} /></p>}
            {passages.length > 0 && <p className="muted note labels">Passages labelled <LabelList labels={passages} /></p>}
        </>
    );
}

// A publication collapsed to one line with a Show button, where a labeller in
// effect has applied a label that the feed hides. Show lasts as long as this
// component is mounted and shows the same version: an edited publication is
// collapsed again.
function Collapsed({ publication, what, children }: { publication: Publication; what: string; children: ReactNode }) {
    const { me } = useContext(Blocks);
    const shown = `${publication.did ?? ''} ${publication.versions[publication.current ?? 0]?.opid ?? ''}`;
    const [revealed, setRevealed] = useState<string | null>(null);
    const labels = collapsingLabels(publication, me);

    if (revealed === shown || labels.length === 0) {
        return <>{children}</>;
    }

    return (
        <p className="muted note collapsed">
            <span>{what} labelled <LabelList labels={labels} /></span>{' '}
            <button className="quiet" onClick={() => setRevealed(shown)}>Show</button>
        </p>
    );
}

// What a publication is called on the line that collapses it.
const whatIs = (object: NonNullable<Publication['memeplex']>) => (object.kind === 'reply'
    ? 'Reply'
    : object.kind === 'paper' ? 'Paper' : object.kind === 'collection' ? 'Collection' : typeof object.title === 'string' && object.title.trim() ? 'Article' : 'Post');

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

const when = (publication: Publication) => {
    const time = publication.versions[0]?.position?.time;

    return time ? new Date(time).toLocaleString() : '';
};

// The only sign that something of the reader's waits to be anchored, which is a tooltip.
const WAITS = 'Waiting to be anchored';

// The tag an author puts on a publication of their own to pin it to their
// profile (docs/plans/memeplex-reference-1436.md, "Pins"). It is shown as the
// pin, never as a tag badge or a label, from anyone. The pages pin one
// publication at a time.
const PINNED = 'pinned';
// The kinds an author's page lists, which are the kinds a pin counts for.
const PINNABLE = ['post', 'paper', 'reply', 'feed', 'collection'];

// The responses without `pinned` tags, which are not shown as badges.
const withoutPins = (responses: Responses): Responses => ({ ...responses, tags: responses.tags.filter(each => each.tag !== PINNED) });

// What the tooltip on a publication's time says: when it was anchored.
const anchoredWhen = (publication: Publication) => (when(publication) ? `Anchored ${when(publication)}` : undefined);

// When a notification happened: `when`, or when a mention it is listed for began.
const noticedWhen = (publication: Publication) => (publication.mentionedAt ? new Date(publication.mentionedAt).toLocaleString() : when(publication));

// When the version shown of an object was anchored, said as a tooltip is.
const anchoredShown = (publication: Publication) => {
    const time = publication.versions[publication.current ?? 0]?.position?.time;

    return time ? `Anchored ${new Date(time).toLocaleString()}` : undefined;
};

function SignIn({ api, onSignedIn, onStarted, pollMs }: {
    api: Api; onSignedIn: (did: string) => void; pollMs: number;
    // Told when a challenge is asked for, before it is.
    onStarted?: () => void;
}) {
    const [asked, setAsked] = useState<{ challenge: string; link: string } | null>(null);
    const [answered, setAnswered] = useState<string | null>(null);
    const [response, setResponse] = useState('');
    const [error, setError] = useState('');
    const [requesting, setAsking] = useState(false);

    // Counts the challenges asked for, so that an answer about one that has been
    // replaced is not taken for the one on show.
    const asking = useRef(0);

    const ask = useCallback(async () => {
        const mine = asking.current += 1;

        onStarted?.();
        setError('');
        setAnswered(null);
        setAsked(null);
        // One at a time: each challenge sets the cookie that says which one
        // this browser asked for, and the last to arrive would win.
        setAsking(true);
        try {
            const challenge = await api.challenge();

            if (mine === asking.current) {
                setAsked(challenge);
            }
        }
        catch (failure) {
            if (mine === asking.current) {
                setError(message(failure));
            }
        }
        finally {
            setAsking(false);
        }
    }, [api, onStarted]);

    // While a challenge is out and unanswered, ask whether a wallet has sent
    // its answer to the service.
    useEffect(() => {
        if (!asked || answered) {
            return;
        }

        const mine = asking.current;
        const timer = setInterval(async () => {
            try {
                const state = await api.login();

                if (mine === asking.current && state.answered) {
                    setAnswered(state.answered);
                }
            }
            catch (failure) {
                if (mine === asking.current) {
                    setAsked(null);
                    setError(message(failure));
                }
            }
        }, pollMs);

        return () => clearInterval(timer);
    }, [api, asked, answered, pollMs]);

    const finish = async (body: { response?: string; confirm?: string }) => {
        setError('');
        try {
            const state = await api.login(body);

            if (state.did) {
                onSignedIn(state.did);
            }
            else if (state.answered) {
                setAnswered(state.answered);
            }
        }
        catch (failure) {
            setAsked(null);
            setAnswered(null);
            setError(message(failure));
        }
    };

    return (
        <section className="card">
            <h2>Sign in</h2>
            <p>Memepool publishes for you with your permission. Your key stays in your wallet.</p>
            {error && <p role="alert" className="error">{error}</p>}

            {!asked && <button disabled={requesting} onClick={ask}>Sign in with your wallet</button>}

            {asked && !answered && (
                <>
                    <p>Scan this with your wallet, or open it on this device.</p>
                    <QRCodeSVG className="qr" value={asked.link} size={176} aria-label="Sign-in challenge" />
                    <OpenIn link={asked.link} kind="challenge" />
                    <p className="muted">Waiting for your wallet…</p>
                    <details>
                        <summary>My wallet gave me a response to paste</summary>
                        <p className="mono">Challenge: {asked.challenge}</p>
                        <label>
                            Response
                            <input value={response} onChange={event => setResponse(event.target.value)} placeholder="did:cid:…" />
                        </label>
                        <button disabled={!response.trim()} onClick={() => finish({ response: response.trim() })}>Sign in</button>
                    </details>
                </>
            )}

            {asked && answered && (
                <>
                    <p>A wallet answered as:</p>
                    {/* Shown as an identity is elsewhere, but not as a link: following it would leave the sign-in. */}
                    <p><Visits.Provider value={undefined}><Identity did={answered} /></Visits.Provider></p>
                    {/* The name and address are claims, so the whole DID is shown for the user to check. */}
                    <p className="mono">{answered}</p>
                    <p>Anyone can answer a sign-in challenge. Continue only if this is your identity.</p>
                    <button onClick={() => finish({ confirm: answered })}>This is me</button>{' '}
                    <button className="quiet" onClick={ask}>That is not me</button>
                </>
            )}
        </section>
    );
}

// A button that puts a link on the clipboard, and says whether it did. Where a
// page may not write to the clipboard, the link beside it is selected for the
// reader to copy by hand.
// `unable` is what is said when the browser will not copy. Where the text is
// not on the page to be selected, it says the text.
function Copy({ text, label, unable = 'Could not copy. Select the link and copy it.' }: { text: string; label: string; unable?: string }) {
    const [said, setSaid] = useState('');

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(text);
            setSaid('Copied');
        }
        catch {
            setSaid(unable);
        }
    };

    return (
        <>
            <button className="quiet" onClick={copy}>{label}</button>
            {said && <span className="muted" role="status"> {said}</span>}
        </>
    );
}

// Whether a click is a plain left click, which the pages follow themselves; any other opens a new tab or window.
const plainClick = (event: MouseEvent<HTMLElement>) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

// Whether a click was on a publication itself: not on something in it that
// does something of its own, and not the end of selecting some of its text.
const onItself = (event: MouseEvent<HTMLElement>) =>
    event.button === 0
    // A click in a dialog rendered elsewhere in the page reaches the publication through React, not through the page.
    && event.currentTarget.contains(event.target as Node)
    && !(event.target as Element).closest('a, button, input, textarea, select, label, summary, [role="menu"], .actions')
    && !window.getSelection()?.toString();

// What else can be done with a publication, behind one button: each thing is
// done when chosen, and what it has to say of how that went is said beside
// the button.
function Menu({ items }: { items: { label: string; act: () => Promise<string | void> | string | void }[] }) {
    const [open, setOpen] = useState(false);
    const [said, setSaid] = useState('');
    const within = useRef<HTMLSpanElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) {
            return undefined;
        }

        list.current?.querySelector('button')?.focus();

        const outside = (event: Event) => {
            if (!within.current?.contains(event.target as Node)) {
                setOpen(false);
            }
        };

        document.addEventListener('mousedown', outside);

        return () => document.removeEventListener('mousedown', outside);
    }, [open]);

    const choose = async (act: () => Promise<string | void> | string | void) => {
        setOpen(false);
        button.current?.focus();
        setSaid((await act()) || '');
    };

    return (
        <span
            className="more"
            ref={within}
            onBlur={event => {
                // The keyboard has left it for something else.
                if (!within.current?.contains(event.relatedTarget as Node | null)) {
                    setOpen(false);
                }
            }}
            onKeyDown={event => {
                // From the button as from what is under it.
                if (open && event.key === 'Escape') {
                    setOpen(false);
                    button.current?.focus();
                }
            }}
        >
            {said && <span className="muted" role="status">{said} </span>}
            <button ref={button} className="quiet" aria-label="More" aria-haspopup="menu" aria-expanded={open} onClick={() => { setSaid(''); setOpen(!open); }}>⋯</button>
            {open && (
                <div
                    ref={list}
                    role="menu"
                    onKeyDown={event => {
                        const each = [...list.current!.querySelectorAll('button')];
                        const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;

                        if (step) {
                            event.preventDefault();
                            each[(each.indexOf(document.activeElement as HTMLButtonElement) + step + each.length) % each.length].focus();
                        }
                    }}
                >
                    {items.map(item => <button key={item.label} role="menuitem" className="quiet" onClick={() => choose(item.act)}>{item.label}</button>)}
                </div>
            )}
        </span>
    );
}

// Asks before something is done that changes more than the user may expect:
// says what will happen, and does it only on Continue. Cancel, or Escape,
// leaves everything as it was.
//
// It is a modal dialog: it is shown over the page, which is inert while it is
// open, Tab and Shift+Tab move between its buttons and not out of it, and
// when it closes the focus goes back to what had it when it opened, which is
// what opened it.
function Ask({ label, children, busy = false, onContinue, onCancel }: {
    label: string; children: ReactNode; busy?: boolean; onContinue: () => void; onCancel: () => void;
}) {
    return (
        <Modal label={label} busy={busy} onCancel={onCancel}>
            <p>{children}</p>
            <button disabled={busy} onClick={onContinue}>Continue</button>{' '}
            <button className="quiet" disabled={busy} onClick={onCancel}>Cancel</button>
        </Modal>
    );
}

// A dialog over the page, which is inert until the dialog closes: Tab moves
// among its controls, Escape cancels it unless it is busy, and the focus goes
// back to what opened it. It asks before something is done unless it is given
// another `role`.
function Modal({ label, children, busy = false, onCancel, role = 'alertdialog' }: {
    label: string; children: ReactNode; busy?: boolean; onCancel: () => void; role?: 'alertdialog' | 'dialog';
}) {
    const box = useRef<HTMLDivElement>(null);
    const [host] = useState(() => document.createElement('div'));
    const [opener] = useState(() => document.activeElement);

    useLayoutEffect(() => {
        document.body.appendChild(host);

        const quieted = [...document.body.children].filter(each => each !== host && !each.hasAttribute('inert'));

        quieted.forEach(each => each.setAttribute('inert', ''));
        box.current?.querySelector('button')?.focus();

        return () => {
            quieted.forEach(each => each.removeAttribute('inert'));
            host.remove();

            if (opener instanceof HTMLElement && opener.isConnected) {
                opener.focus();
            }
        };
    }, [host, opener]);

    return createPortal(
        <div className="asking">
            <div
                ref={box}
                role={role}
                aria-modal="true"
                aria-label={label}
                className="card ask"
                onKeyDown={event => {
                    if (event.key === 'Escape' && !busy) {
                        event.preventDefault();
                        onCancel();
                    }
                    if (event.key === 'Tab') {
                        const controls = [...box.current!.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href]')]
                            .filter(each => !(each as HTMLButtonElement).disabled);
                        const at = controls.indexOf(document.activeElement as HTMLElement);

                        event.preventDefault();
                        controls[(at + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
                    }
                }}
            >
                {children}
            </div>
        </div>,
        host,
    );
}

// The amounts a zap offers at once, in sats, the most it may be, and the most
// bytes of UTF-8 a reader's note to it may have, as the service holds them.
const ZAP_AMOUNTS = [21, 100, 1000];
const ZAP_MAX = 1_000_000;
const ZAP_NOTE_LIMIT = 280;

// Zap: sends sats to an author from the reader's own Lightning wallet. Shown
// only where the author can receive a zap on this site, and never for the
// reader's own DID. A zap for a publication carries a link to it.
function Zap({ author, publication, icon = false }: { author: string; publication?: string; icon?: boolean }) {
    const rows = useContext(Rows);
    const { lightning, name } = usePerson(author);
    const [open, setOpen] = useState(false);

    if (!rows || !lightning || rows.me.did === author) {
        return null;
    }

    return (
        <>
            {icon
                ? <Action icon="zap" label="Zap" tip={`Zap ${name || short(author)}`} onClick={() => setOpen(true)} />
                : <button className="quiet" onClick={() => setOpen(true)}>Zap</button>}
            {open && <ZapDialog api={rows.api} author={author} publication={publication} onClose={() => setOpen(false)} />}
        </>
    );
}

// Asks how much to send and a note, gets an invoice from the service, and
// shows it to pay in any Lightning wallet. The payment is made in the
// reader's wallet: the pages cannot tell whether it arrived, so they say so
// and offer Done, not a confirmation.
function ZapDialog({ api, author, publication, onClose }: { api: Api; author: string; publication?: string; onClose: () => void }) {
    const { name } = usePerson(author);
    const [amount, setAmount] = useState(ZAP_AMOUNTS[1]);
    const [other, setOther] = useState('');
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [invoice, setInvoice] = useState<ZapInvoice | null>(null);
    const [copied, setCopied] = useState('');
    // The form's button goes when the invoice comes, in the same dialog, so the
    // focus is put on the invoice's link.
    const paying = useRef<HTMLAnchorElement>(null);
    const who = name || short(author);

    useEffect(() => {
        if (invoice) {
            paying.current?.focus();
        }
    }, [invoice]);
    const chosen = other.trim() ? Number(other) : amount;
    const noteBytes = new TextEncoder().encode(note.trim()).length;
    const usable = Number.isInteger(chosen) && chosen >= 1 && chosen <= ZAP_MAX && noteBytes <= ZAP_NOTE_LIMIT;

    const ask = async () => {
        setBusy(true);
        setError('');
        try {
            setInvoice(await api.zap(author, chosen, note.trim(), publication));
        }
        catch (failed) {
            setError(`No invoice: ${failed instanceof Error ? failed.message : String(failed)}`);
        }
        finally {
            setBusy(false);
        }
    };

    if (invoice) {
        const link = `lightning:${invoice.bolt11}`;

        return (
            <Modal label={`Zap ${who}`} role="dialog" onCancel={onClose}>
                <h3>Zap {who} {invoice.amount} sats</h3>
                <p>Pay this invoice from your Lightning wallet.</p>
                <QRCodeSVG className="qr" value={link} size={176} aria-label="Lightning invoice" />
                <p className="invoice"><code>{invoice.bolt11}</code></p>
                <p>
                    <a ref={paying} href={link}>Open in your wallet</a>{' '}
                    <button className="quiet" onClick={async () => setCopied(await copying(invoice.bolt11, 'Could not copy. Copy the invoice above.')())}>Copy invoice</button>
                    {copied && <span className="muted" role="status"> {copied}</span>}
                </p>
                {invoice.memo && <p className="muted">Memo: {invoice.memo}</p>}
                <p className="muted">
                    You pay in your own wallet, and Memepool cannot tell whether the payment arrived.
                    The invoice can be paid until {new Date(invoice.expires).toLocaleString()}.
                </p>
                <button onClick={onClose}>Done</button>
            </Modal>
        );
    }

    return (
        <Modal label={`Zap ${who}`} role="dialog" busy={busy} onCancel={onClose}>
            <h3>Zap {who}</h3>
            <p>
                Send sats to {who} from your own Lightning wallet.
                {publication && ' The memo links to this publication.'}
            </p>
            <div role="group" aria-label="Amount">
                {ZAP_AMOUNTS.map(each => (
                    <button
                        key={each}
                        className={!other.trim() && amount === each ? 'quiet mine' : 'quiet'}
                        aria-pressed={!other.trim() && amount === each ? 'true' : 'false'}
                        disabled={busy}
                        onClick={() => { setAmount(each); setOther(''); }}
                    >
                        {each.toLocaleString()} sats
                    </button>
                ))}
                <label>
                    {' '}Other amount{' '}
                    <input type="number" min={1} max={ZAP_MAX} step={1} inputMode="numeric" value={other} disabled={busy} onChange={event => setOther(event.target.value)} />
                </label>
            </div>
            <label>
                Note (optional)
                <textarea rows={2} value={note} disabled={busy} onChange={event => setNote(event.target.value)} />
            </label>
            {noteBytes > ZAP_NOTE_LIMIT && <p className="error">The note is too long.</p>}
            {error && <p role="alert" className="error">{error}</p>}
            <button disabled={!usable || busy} onClick={ask}>{busy ? 'Getting an invoice…' : `Get an invoice for ${Number.isInteger(chosen) ? chosen.toLocaleString() : '…'} sats`}</button>{' '}
            <button className="quiet" disabled={busy} onClick={onClose}>Cancel</button>
        </Modal>
    );
}

// What a draft's key names, for the user: the composer it was written in.
function draftNamed(key: string): string {
    const [kind, ...rest] = key.split(':');
    const did = rest.join(':');

    if (kind === 'reply') {
        return `A reply to ${short(did)}`;
    }
    if (kind === 'edit') {
        return `An edit of ${short(did)}`;
    }

    const named = { post: 'A post', article: 'An article', paper: 'A paper' }[kind] ?? 'A draft';
    const related = key.match(/^[a-z]+:([a-z-]+):(did:.+)$/);

    return related ? `${named} (${RELATED_DRAFTS[related[1]] ?? related[1]} of ${short(related[2])})` : named;
}

// The start of what a draft holds, to tell drafts apart.
function draftGist(fields: Record<string, unknown> | undefined): string {
    const said = [fields?.title, fields?.text, fields?.body].find(each => typeof each === 'string' && each.trim()) as string | undefined;

    return said ? `: "${said.trim().slice(0, 60)}${said.trim().length > 60 ? '…' : ''}"` : '';
}

// Saves the user's drafts to a file, each with the text another tab wrote
// beside it where there is one.
function downloadDrafts(records: DraftRecord[]): void {
    const kept = records.map(({ key, current, others }) => ({
        key,
        fields: current.fields,
        updated: current.updated,
        ...(others.length > 0 ? { otherTabs: others.map(each => ({ fields: each.fields, updated: each.updated })) } : {}),
    }));
    const address = URL.createObjectURL(new Blob([JSON.stringify(kept, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');

    link.href = address;
    link.download = 'memepool-drafts.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(address), 0);
}

// Asks a user who is signing out what becomes of their drafts in this
// browser, which may be shared: they are saved to a file, kept on this device
// (only where the browser stores them) or discarded. Nothing is removed, or
// left behind, without that choice.
function SigningOutDrafts({ drafts, onDone }: { drafts: DraftStore; onDone: (signOut: boolean) => void }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const all = drafts.all();
    const here = drafts.storesLocally();
    const discard = async () => {
        setBusy(true);
        try {
            await drafts.clear();
        }
        catch (failure) {
            setBusy(false);
            setError(`The drafts were not removed from this browser: ${message(failure)}`);
            return;
        }
        onDone(true);
    };

    return (
        <Modal label="Drafts in this browser" busy={busy} onCancel={() => onDone(false)}>
            <p>{all.length === 1 ? 'You have a draft' : `You have ${all.length} drafts`} in this browser:</p>
            <ul>
                {all.map(({ key, current, others }) => (
                    <li key={key}>
                        {draftNamed(key)}{draftGist(current.fields)}
                        {others.length > 0 && ' (also changed in another tab)'}
                        {drafts.errorOf(key) && <span className="muted">. Storing it failed: {drafts.errorOf(key)}</span>}
                    </li>
                ))}
            </ul>
            <p>
                {here
                    ? 'Someone else who uses this browser could read drafts kept here.'
                    : 'This browser is not storing drafts, so they are lost unless they are saved to a file.'}
            </p>
            {error && <p role="alert">{error}</p>}
            <button className="quiet" disabled={busy} onClick={() => downloadDrafts(all)}>Save to a file</button>{' '}
            {here && <><button className="quiet" disabled={busy} onClick={() => onDone(true)}>Keep them on this device</button>{' '}</>}
            <button className="quiet" disabled={busy} onClick={discard}>Discard them</button>{' '}
            <button className="quiet" disabled={busy} onClick={() => onDone(false)}>Cancel</button>
        </Modal>
    );
}

// What the user is told before a publication of theirs that this site does not
// hold under their grant in force is continued here: who holds it, by the grant
// its head names (none for the user's own key), and what continuing does. The
// other site is named by its host where it has confirmed its address.
const heldBy = (grant: unknown, host?: string) => (grant === undefined ? 'under your own key' : host ? `at ${host}` : 'by another site');
const noLonger = (grant: unknown, host?: string) => (grant === undefined
    ? 'it can no longer be changed under your own key'
    : `${host ?? 'the other site'} can no longer change it`);
const continuingEdit = (what: string, grant: unknown, host?: string) =>
    `This ${what} is held ${heldBy(grant, host)}. Saving continues it here, under your grant to this site, and ${noLonger(grant, host)}.`;
const continuingWithdrawal = (what: string, grant: unknown, host?: string) =>
    `This ${what} is held ${heldBy(grant, host)}. Withdrawing continues it here, under your grant to this site, and then withdraws it.`;

// The host of a site's address, which is how a site is named.
const hostOf = (site: string): string => {
    try {
        return new URL(site).host;
    }
    catch {
        return site;
    }
};

// The sites that published an open publication and that made the version
// shown, where each has confirmed that it is the client: the client is the
// controller of the creation, and of that version, where the version names a
// grant. A version without one was made under its author's own key, by no
// site. Nothing is read until the publication is open, or for no version, and
// a site that is not confirmed is not named. They are read again each time
// the thread is (`reads`), so a lookup that failed is tried again.
interface Sites {
    published?: { site: string; here: boolean };
    held?: { site: string; here: boolean };
    // Whether the client that holds it is not the one that published it.
    moved?: boolean;
}

function useSites(api: Api, publication: Publication, shown: string | undefined, reads: number): Sites {
    const created = publication.versions[0]?.opid;
    // What was found, with the versions it was found for, so that what was
    // found for another version is not shown while this one is read.
    const [found, setFound] = useState<{ of: string; sites: Sites } | undefined>(undefined);

    useEffect(() => {
        let live = true;

        // Nothing is asked before the thread's first read.
        if (shown === undefined || reads === 0) {
            return undefined;
        }

        const clientAt = (version: string | undefined) => (version ? api.clientAt(version).catch(() => undefined) : Promise.resolve(undefined));
        const siteOf = (did: string | undefined) => (did ? api.site(did).catch(() => undefined) : Promise.resolve(undefined));

        void (async () => {
            const [creator, holder] = await Promise.all([clientAt(created), clientAt(shown)]);
            const moved = holder !== undefined && holder !== creator;
            const published = await siteOf(creator);
            const held = moved ? await siteOf(holder) : holder === undefined ? undefined : published;

            if (live) {
                setFound({ of: `${created} ${shown}`, sites: { ...(published ? { published } : {}), ...(held ? { held } : {}), moved } });
            }
        })();

        return () => { live = false; };
    }, [api, created, shown, reads]);

    return found && shown !== undefined && found.of === `${created} ${shown}` ? found.sites : {};
}

// A link to a site that has confirmed its address, by its host.
function SiteLink({ site }: { site: string }) {
    return <a href={site} rel="noopener noreferrer" title={site}>{hostOf(site)}</a>;
}

// Where an open publication was published and where it is held, for each site
// that has confirmed it.
function SitesLine({ sites }: { sites: Sites }) {
    const held = sites.moved ? sites.held : undefined;

    if (!sites.published && !held) {
        return null;
    }

    return (
        <p className="muted note sites">
            {sites.published && <>Published at <SiteLink site={sites.published.site} /></>}
            {sites.published && held && ' · '}
            {held && <>Held at <SiteLink site={held.site} /></>}
        </p>
    );
}
const continuingUndo = (what: string) =>
    `${what} is held by another site. Taking it back continues it here, under your grant to this site, and then withdraws it.`;

// What a publication is, in what the user is told of it.
const kindIn = (memeplex?: Publication['memeplex']) => (memeplex?.kind === 'reply' || memeplex?.kind === 'paper' || memeplex?.kind === 'collection'
    ? memeplex.kind
    : typeof memeplex?.title === 'string' ? 'article' : 'post');

// The action a grant's scope lists for the service to create an object of a
// kind. A continuation is a creation, so changing a publication this site does
// not hold needs it.
const actionOf = (kind: unknown) => ({
    post: 'memeplex:post', paper: 'memeplex:post', reply: 'memeplex:reply', tag: 'memeplex:tag', collection: 'memeplex:collection',
} as Record<string, string>)[String(kind)];

// What copies a text when it is chosen, and says how that went.
const copying = (text: string, unable: string) => async () => {
    try {
        await navigator.clipboard.writeText(text);

        return 'Copied';
    }
    catch {
        return unable;
    }
};

// What each action a grant may list lets Memepool do, in the reader's words.
const ACTIONS: Record<string, string> = {
    'memeplex:post': 'Post, boost, and write articles and papers',
    'memeplex:reply': 'Reply and review',
    'memeplex:rate': 'Rate',
    'memeplex:tag': 'Tag and like',
    'memeplex:feed': 'Publish feeds',
    'memeplex:collection': 'Publish collections',
};

// How long before a grant expires the reader is told that it is about to.
const EXPIRES_SOON = 7 * 24 * 60 * 60 * 1000;

// How a grant's end stands at `now`: no end, within a week of it, or past it.
type GrantEnd = 'lasting' | 'soon' | 'expired';

function endOf(end: number, now: number): GrantEnd {
    if (Number.isNaN(end)) {
        return 'lasting';
    }
    if (end <= now) {
        return 'expired';
    }

    // At the week itself it is soon: the moment that is waited for is the one that says so.
    return end - now <= EXPIRES_SOON ? 'soon' : 'lasting';
}

// The grants a user with a grant in force publishes under.
const heldOf = (me: Me) => me.held ?? [{ did: me.grant!, registry: me.registry ?? '', ...(me.actions ? { actions: me.actions } : {}) }];
const endsOf = (me: Me) => heldOf(me).map(each => (each.expiresAt ? Date.parse(each.expiresAt) : NaN));

// What is said of the ends of a user's grants, where one has expired or expires soon.
function grantWarning(me: Me, now: number): string {
    const states = endsOf(me).map(end => endOf(end, now));

    return (states.includes('expired') && 'A grant has expired') || (states.includes('soon') && 'A grant expires soon') || '';
}

// The time the grants are shown against on the settings page. It moves on,
// and `onChange` asks the service for the grants anew, when the user comes back to the page, which
// they left to change a grant in their wallet, and when a grant comes to
// within a week of its end or to its end.
function useGrantClock(me: Me, onChange: () => void): number {
    const [now, setNow] = useState(() => Date.now());
    const granted = me.grant !== undefined;
    const ends = granted ? endsOf(me) : [];
    // The next moment at which what is said of a grant's end changes.
    const next = Math.min(...ends.flatMap(end => [end - EXPIRES_SOON, end]).filter(at => at > now));

    useEffect(() => {
        if (!granted) {
            return undefined;
        }

        const back = () => {
            if (document.visibilityState === 'visible') {
                setNow(Date.now());
                onChange();
            }
        };

        document.addEventListener('visibilitychange', back);

        return () => document.removeEventListener('visibilitychange', back);
    }, [granted, onChange]);

    useEffect(() => {
        if (!Number.isFinite(next)) {
            return undefined;
        }

        // The wait is from the present, not from `now`, which may be long past
        // by the time a grant is first held. A timer takes no wait longer than
        // this, and one that long is restarted when it ends.
        const timer = setTimeout(() => { setNow(Date.now()); onChange(); }, Math.min(Math.max(next - Date.now(), 0), 2 ** 31 - 1));

        return () => clearTimeout(timer);
    }, [next, now, onChange]);

    return now;
}

// The grants Memepool publishes under for the user: what each allows, the
// chain what is published under it is anchored on, and when it ends. They are
// shown and not changed here: a grant is the user's, made and changed in
// their wallet, which holds their key.
function Granted({ me, now, onCheck }: { me: Me; now: number; onCheck: () => Promise<boolean> }) {
    const [checking, setChecking] = useState(false);
    const check = async () => {
        setChecking(true);
        try {
            await onCheck();
        }
        finally {
            setChecking(false);
        }
    };
    const held = heldOf(me);
    const ends = endsOf(me);
    const states = ends.map(end => endOf(end, now));
    const said = grantWarning(me, now);
    const registries = [...new Set(held.map(each => each.registry))];
    const all = [...new Set(held.flatMap(each => each.actions ?? Object.keys(ACTIONS)))];
    const missing = Object.keys(ACTIONS).some(action => !all.includes(action));
    const several = held.length > 1;
    const preferred = Object.entries(me.preferred ?? {});

    return (
        <section className="card granted" aria-labelledby="settings-grant">
            <h3 id="settings-grant">Your grant</h3>
            <p>
                Publishing on {registries.join(' and ')}
                {said && <span className="badge" role="status">{said}</span>}
            </p>
            <p className="muted">
                You have let Memepool publish in your name{several
                    ? `, by ${held.length} grants.`
                    : '.'}
            </p>
            {me.kinds && (several || preferred.length > 0) && (
                <section aria-labelledby="settings-registries">
                    <h4 id="settings-registries">New publications go under</h4>
                    <dl>
                        {Object.keys(KIND_NAMES).map(kind => {
                            const did = me.kinds?.[kind];
                            const registry = held.find(each => each.did === did)?.registry;
                            const chosen = me.preferred?.[kind];

                            return (
                                <div key={kind}>
                                    <dt>{KIND_NAMES[kind]}</dt>
                                    <dd>
                                        {did && registry
                                            ? <>{registry} <span className="mono" title={did}>{short(did)}</span>{chosen === registry && <span className="muted"> (this site's choice)</span>}</>
                                            : <span className="muted">No grant of yours allows these</span>}
                                        {registry && chosen && chosen !== registry && (
                                            <span className="muted">
                                                {me.missing?.registries.includes(chosen)
                                                    ? `, since you have no grant on ${chosen}, where this site publishes them`
                                                    : me.awaiting?.includes(chosen)
                                                        ? `. A grant of yours on ${chosen}, where this site publishes them, is waiting to be anchored`
                                                        : `, since your grant on ${chosen}, where this site publishes them, does not allow them`}
                                            </span>
                                        )}
                                    </dd>
                                </div>
                            );
                        })}
                    </dl>
                    <p className="muted">An edit or a withdrawal goes under the grant the publication is held under.</p>
                    {me.missing && (
                        <>
                            <p>
                                To have them published where this site chooses, grant Memepool on {me.missing.registries.join(' and ')} too.
                                Open this in your wallet and approve it.
                            </p>
                            <QRCodeSVG className="qr" value={me.missing.link} size={176} aria-label="Grant request for more registries" />
                            <OpenIn link={me.missing.link} kind="grant" />
                            <p><Copy text={me.missing.link} label="Copy grant link" /></p>
                        </>
                    )}
                    {(me.missing || me.awaiting) && (
                        <button disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check again'}</button>
                    )}
                </section>
            )}
            {held.map((each, index) => (
                <section key={each.did} aria-label={several ? `Grant ${index + 1}` : 'Grant'}>
                    <ul>
                        {(each.actions ?? Object.keys(ACTIONS)).map(action => <li key={action}>{ACTIONS[action] ?? <span className="mono">{action}</span>}</li>)}
                    </ul>
                    {each.narrowed && <p className="muted">No longer allows: {each.narrowed.map(action => ACTIONS[action] ?? action).join(', ')}</p>}
                    <dl>
                        <dt>Registry</dt>
                        <dd>{each.registry}: what is published under it is anchored there</dd>
                        <dt>Expires</dt>
                        <dd>
                            {Number.isNaN(ends[index]) ? 'Never' : new Date(ends[index]).toLocaleString()}
                            {states[index] === 'soon' && '. Change it in your wallet to go on publishing under it after that.'}
                            {states[index] === 'expired' && '. It has expired, and nothing more is published under it.'}
                        </dd>
                        <dt>Grant</dt>
                        <dd><span className="mono" title={each.did}>{short(each.did)}</span> <Copy text={each.did} label="Copy grant DID" unable={`Could not copy. The DID is ${each.did}`} /></dd>
                    </dl>
                </section>
            ))}
            {missing && <p className="muted">What your {several ? 'grants do' : 'grant does'} not allow is not offered here.</p>}
            <p className="muted">Change or revoke {several ? 'them' : 'it'} in your wallet, under Auth, in Grants.</p>
        </section>
    );
}

// `onChecked` asks the service anew, and answers whether the service said how
// the reader stands: it did not where the request failed, which is said elsewhere.
function GrantPrompt({ me, onChecked }: { me: Me; onChecked: () => Promise<boolean> }) {
    const [checking, setChecking] = useState(false);
    // When the service was last asked and still had no grant to publish under.
    const [checked, setChecked] = useState<Date | null>(null);

    // A check that finds a grant puts this prompt away. One that finds none
    // leaves it as it was, so it says that it asked, and when.
    const check = async () => {
        setChecking(true);
        try {
            // What is said to have been found is what the service answered, and nothing where it did not.
            setChecked(await onChecked() ? new Date() : null);
        }
        finally {
            setChecking(false);
        }
    };
    const waiting = Boolean(me.pending && me.pending.length > 0);
    // It stays while the service is asked again, and changes when that answers.
    const said = checked && (
        <p className="muted" role="status">
            {waiting ? 'Not anchored yet' : 'No grant of yours was found'}, as of {checked.toLocaleTimeString()}.
            {waiting && ' A chain can take from minutes to hours.'}
        </p>
    );

    return (
        <section className="card">
            <h2>Let Memepool publish for you</h2>
            {me.ended && (
                <p>
                    Your grant to Memepool {me.ended.how === 'expired' ? 'expired' : 'was ended'} on {new Date(me.ended.at).toLocaleString()}.
                </p>
            )}
            {me.pending && me.pending.length > 0 ? (
                <>
                    <p>Your grant is waiting to be anchored on its chain. Memepool can publish for you once it is.</p>
                    <button disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check again'}</button>
                    {said}
                </>
            ) : (
                <>
                    <p>
                        Open this in your wallet and approve it. The grant lets Memepool publish in your
                        name, and you can change or revoke it in your wallet at any time.
                    </p>
                    {me.link && (
                        <>
                            <QRCodeSVG className="qr" value={me.link} size={176} aria-label="Grant request" />
                            <OpenIn link={me.link} kind="grant" />
                            <label>
                                Or copy the grant link
                                <input readOnly value={me.link} onFocus={event => event.target.select()} />
                            </label>
                            <p><Copy text={me.link} label="Copy grant link" /></p>
                        </>
                    )}
                    {me.unavailable
                        ? <p role="alert" className="error">Memepool cannot be granted here: {me.unavailable}.</p>
                        : <button disabled={checking} onClick={check}>{checking ? 'Checking…' : 'I have approved it'}</button>}
                    {said}
                </>
            )}
        </section>
    );
}

// What an object says. A short one says it in `text`. A longer one keeps its
// words apart, under `content`, and a paper gives a `summary` of them. A post
// with neither and a `target` is a boost of that object.
// Which version of a publication is shown, as something to compare.
const versionKey = (publication: Publication) => `${publication.current ?? 0} ${publication.versions[publication.current ?? 0]?.opid ?? ''}`;

// The Markdown that embeds the version of a publication that is shown. Its
// words are what is shown where the embed cannot be: the title, or what it is.
const embedFor = (publication: Publication) => {
    const words = String(publication.memeplex?.title ?? publication.memeplex?.kind ?? 'post').replace(/[[\]\\\n]/g, ' ').trim();

    return `![${words}](v:${shownVersion(publication)})`;
};

// The version of a publication that is shown: the last one attributed.
const shownVersion = (publication: Publication) => publication.versions[publication.current ?? 0]?.opid;

// What the node has of a publication, where that is a version its chain has
// yet to anchor: one the indexer has not read, or has read and says is
// pending. A version that will never be published is none.
//
// Nothing is known where what the node has is not the same object: an edit
// changes neither what kind of object it is nor whose.
const awaited = (
    publication: Publication, last: { versionId: string; memeplex: NonNullable<Publication['memeplex']> } | undefined,
): NonNullable<Publication['memeplex']> | null | undefined => {
    const known = publication.versions.find(each => each.opid === last?.versionId);

    if (!last || (known && known.outcome !== 'pending')) {
        return null;
    }

    return last.memeplex.kind === publication.memeplex?.kind && last.memeplex.author === publication.memeplex?.author
        ? last.memeplex
        : undefined;
};

// Has each of some things done, a few at a time, and gives what each made.
async function inTurn<T, R>(things: T[], make: (thing: T) => Promise<R>, atOnce = 6): Promise<R[]> {
    const made: R[] = new Array(things.length);
    let next = 0;

    await Promise.all(Array.from({ length: Math.min(atOnce, things.length) }, async () => {
        while (next < things.length) {
            const at = next;

            next += 1;
            made[at] = await make(things[at]);
        }
    }));

    return made;
}

// What the open post's text is marked with, and how a selection in it is
// taken, for one version of it: `text` is the text the marks' offsets count in,
// a post's `text` or an article's body, and a text shown that is not that text
// is not marked.
interface PassageView {
    did: string;
    version: string;
    text: string;
    marks: Mark[];
    onMark: (ids: string[]) => void;
    // Where a passage can be selected to respond to.
    onSelect?: (range: { start: number; end: number } | undefined) => void;
    // Told which passages have a mark in the text shown.
    onMarked?: (ids: string[]) => void;
}

const Passages = createContext<PassageView | undefined>(undefined);

// Where a quote occurs once in a source, by the source's bytes and the quote:
// each scan of a body is made once, however often the passages are placed again.
const quotesFound = new WeakMap<Uint8Array, Map<string, PassageRange | undefined>>();

function againIn(bytes: Uint8Array, exact: unknown): PassageRange | undefined {
    if (typeof exact !== 'string') {
        return undefined;
    }

    let found = quotesFound.get(bytes);

    if (!found) {
        found = new Map();
        quotesFound.set(bytes, found);
    }
    if (!found.has(exact)) {
        found.set(exact, passageAgain(bytes, exact));
    }

    return found.get(exact);
}

// The Markdown properties that mark a text, where the view is of that text.
const markingOf = (view: PassageView | undefined, text: string) => (view && view.text === text
    ? { marks: view.marks, onMark: view.onMark, onSelect: view.onSelect, onMarked: view.onMarked }
    : {});

// Shows a body whose bytes are not UTF-8, with each sequence that is not in
// place of a character.
const lossy = new TextDecoder();

// The body of an article, which is kept apart from its entry, on IPFS. The
// entry gives its CID, and the node serves it: an article is read wherever
// it is shown. A CID names one text, so another version's is another CID.
// It is read as bytes, which a passage's offsets count, and it is marked only
// where those bytes are UTF-8.
//
// `source` shows the text as its author wrote it and renders none of it.
function Article({ api, cid, source, marking }: { api: Api; cid: string; source?: boolean; marking?: PassageView }) {
    const [body, setBody] = useState<{ text?: string; exact?: boolean; error?: string } | null>(null);

    useEffect(() => {
        let stale = false;

        setBody(null);
        api.body(cid).then(
            bytes => {
                const exact = bytes && exactText(bytes);

                if (!stale) setBody(bytes === undefined ? {} : { text: exact ?? lossy.decode(bytes), exact: exact !== undefined });
            },
            failure => { if (!stale) setBody({ error: message(failure) }); },
        );

        return () => { stale = true; };
    }, [api, cid]);

    if (!body) {
        return <p className="muted">Reading the full text.</p>;
    }
    if (body.error) {
        return <p role="alert" className="error">The full text could not be read: {body.error}</p>;
    }
    if (body.text === undefined) {
        return <p className="muted">The full text is not on this node.</p>;
    }

    return source
        ? <pre className="source">{body.text}</pre>
        : (
            <>
                <Markdown text={body.text} className="text article" {...(body.exact ? markingOf(marking, body.text) : {})} />
                <EmbeddedFiles text={body.text} />
            </>
        );
}

// The files an open article's or paper's text embeds, listed after the text,
// where they may be far apart in a long text. A post's text is short, so its
// cards are not listed again. Each file is listed once and in the order the text first embeds it, with a link that downloads
// each, as the embed itself has. An embed that is no file asset is left out.
function EmbeddedFiles({ text }: { text: string }) {
    const embeds = useContext(Embeds);
    // The files found, with the text they were found in: a list found for
    // an earlier text is not shown under a later one.
    const [files, setFiles] = useState<{ of: string; files: EmbeddedFile[] }>({ of: text, files: [] });

    useEffect(() => {
        const { file, owner, download } = embeds ?? {};

        if (!file || !download) {
            setFiles({ of: text, files: [] });
            return;
        }

        let current = true;

        Promise.all(embedsShown(text).map(async embed => {
            const did = embed.did ?? await owner?.(embed.version).catch(() => undefined);
            const found = did === undefined ? undefined : await file(did, embed.version).catch(() => undefined);

            return found && { key: `${did} ${embed.version}`, found };
        })).then(all => {
            const listed = new Map<string, EmbeddedFile>();

            for (const each of all) {
                if (each && !listed.has(each.key)) {
                    listed.set(each.key, each.found);
                }
            }
            if (current) {
                setFiles({ of: text, files: [...listed.values()] });
            }
        });

        return () => { current = false; };
    }, [embeds, text]);

    const shown = files.of === text ? files.files : [];

    if (shown.length === 0 || !embeds?.download) {
        return null;
    }

    return (
        <section className="files" aria-label="Files">
            <h4>Files</h4>
            <ul>
                {shown.map((each, index) => <li key={`${index} ${each.cid}`}><FileCard file={each} href={embeds.download!(each)} play={embeds.play} view={embeds.view} /></li>)}
            </ul>
        </section>
    );
}

// A publication as a pending version shows it: that version's object, and no
// `preview`, which the indexer made from the body of the version it shows.
function pendingAs(publication: Publication, memeplex: Publication['memeplex']): Publication {
    const { preview: _preview, ...rest } = publication;

    return { ...rest, memeplex };
}

// `full` shows the body of an article, where a list shows its summary, or
// without one the excerpt from the top of its body that the indexer gives
// (`preview`), with the first image its body embeds.
// `source` shows what the author wrote, as text: nothing in it is rendered,
// loaded or followed.
function Body({ object, preview, full, embeds = true, source, marking }: {
    object: NonNullable<Publication['memeplex']>; preview?: Preview; full?: Api; embeds?: boolean; source?: boolean;
    // How the text is marked, where it is the open post's.
    marking?: PassageView;
}) {
    const summary = typeof object.summary === 'string' && object.summary.trim() !== '' ? object.summary : undefined;
    const words = object.text ?? summary;
    // A collection's content is the document of its entries, which is shown as its contents and is no text.
    const collection = object.kind === 'collection';
    const article = object.text === undefined && object.content !== undefined && !collection;
    const cid = (object.content as { cid?: unknown } | undefined)?.cid;
    const listed = article && !(full && typeof cid === 'string');
    // An excerpt is plain text the indexer made from the body, shown as it is.
    const excerpt = listed && !words && typeof preview?.excerpt === 'string' && preview.excerpt !== '' ? preview.excerpt : undefined;
    const image = listed && preview?.image && typeof preview.image.version === 'string' ? preview.image : undefined;

    return (
        <>
            {/* A post's text is Markdown. An article's or a collection's summary is a line about it, shown as it
                is apart from its math, and exactly as written where the source is asked for. */}
            {words && collection && <Summary text={words} source={source} />}
            {listed && (words || excerpt || image) && (
                <ListedPreview summary={words} excerpt={excerpt} image={image} source={source} otherwise={<p className="muted">Open it to read the full text.</p>} />
            )}
            {words && article && !listed && <Summary text={words} source={source} />}
            {object.text && !collection && (source ? <pre className="source">{object.text}</pre> : <Markdown text={object.text} embeds={embeds} {...markingOf(marking, object.text)} />)}
            {/* A post with a summary and neither text nor content shows the summary as a summary. */}
            {summary && object.text === undefined && !article && !collection && <Summary text={summary} source={source} />}
            {article && (!listed
                ? <Article api={full!} cid={cid as string} source={source} marking={marking} />
                : !words && !excerpt && !image && <p className="muted">Open it to read the full text.</p>)}
            {!words && !article && !collection && object.target && (
                <p className="muted">A boost of <span className="mono" title={object.target}>{short(object.target)}</span></p>
            )}
        </>
    );
}

// Who is asked for publications: the indexer. `at` gives one as it was at a
// version, and `now` as it is. `body` reads an article's or paper's body from
// the node, as bytes.
interface Reading {
    at: (did: string, versionId: string) => Promise<Publication | 'no-revision' | undefined>;
    now: (did: string) => Promise<Publication | undefined>;
    body?: (cid: string) => Promise<Uint8Array | undefined>;
}

const Publications = createContext<Reading | undefined>(undefined);

// Counts the reads of the list a publication is shown in. What a boost shows
// is read apart from that list, and is asked for again when the list is read.
// A version's contents never change, so what was found of one is kept for the
// page (`Api.revision`) and only a read that failed is made again.
const Reads = createContext(0);

// How many boosts of boosts are followed to the post they pass on.
const BOOST_DEPTH = 5;
// How many replies up a reply's conversation is followed to find where it starts.
const THREAD_DEPTH = 20;

// How a reader opens a publication from inside another's text. With
// `inThread`, a reply is opened in the thread it belongs to, at that reply.
const Opens = createContext<((publication: Publication, inThread?: boolean) => void) | undefined>(undefined);
// How many times the reader has gone somewhere. A post that is read before it
// is opened is opened only if the reader has gone nowhere since asking.
const Goings = createContext<() => number>(() => 0);

// A publication as it is, where it is one that can be opened: read at this
// moment, and published. A version read earlier is not opened in its place,
// since an answer would be to a version the post may have left behind.
const asItIs = async (read: Reading | undefined, did: string): Promise<Publication | undefined> => {
    const now = await read?.now(did).catch(() => undefined);

    return now?.state === 'published' && now.memeplex ? now : undefined;
};

// How a reader has the service store an image or a file to embed, where they may.
interface Uploading {
    image: (image: Blob) => Promise<{ did: string; versionId: string }>;
    file: (file: Blob, filename: string, type: string) => Promise<{ did: string; versionId: string; filename: string }>;
}

const Uploads = createContext<Uploading | undefined>(undefined);

// The images text may embed, as Text formatting bounds them.
const IMAGE_KINDS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const IMAGE_BYTES = 10_000_000;

// What a reader's pages are given to go by: the way to an author's posts, the
// way to open a publication, how an embed is shown, and what of the reader's
// responses waits, how the reader blocks an author, and how publications are read with
// the labels of the labellers in effect.
function Ways({ visit, open, showVersion, naming, gone, withdrawals, responding, moving, embedding, upload, blocking, siteBlocking, saving, reading, drafts, rows, pinning, children }: {
    visit: (did: string) => void; open: (publication: Publication, inThread?: boolean) => void; gone: () => number; embedding: Embedding;
    // How a link to a publication asks for one of its versions to be shown.
    showVersion?: (did: string, version: string) => void;
    // How the objects that relations name are read.
    naming?: (did: string) => Promise<Publication | undefined>;
    withdrawals: { dids: ReadonlySet<string>; add: (did: string) => void; settle: (dids: string[]) => void };
    responding: { all: Pending[]; change: (change: (all: Pending[]) => Pending[]) => void };
    moving: { where: ReadonlyMap<string, string>; add: (moved: Moved[], ended?: boolean) => void };
    upload?: Uploading; blocking: Blocking; reading: Reading; children: ReactNode;
    // How an admin blocks a DID on the site, where they can.
    siteBlocking?: SiteBlocking;
    // The reader's drafts.
    drafts: DraftStore;
    saving?: Saving;
    // What the row of actions under a listed publication acts with.
    rows?: { api: Api; me: Me; grants: Set<string>; reply: (publication: Publication) => void };
    // The reader's pins and how they are changed.
    pinning?: Pinning;
}) {
    return (
        <Publications.Provider value={reading}>
            <Visits.Provider value={visit}>
                <Opens.Provider value={open}>
                    <Uploads.Provider value={upload}>
                        <Goings.Provider value={gone}>
                            <Withdrawn.Provider value={withdrawals}>
                                <Pendings.Provider value={responding}>
                                    <Moving.Provider value={moving}>
                                        <Embeds.Provider value={embedding}>
                                            <Blocks.Provider value={blocking}>
                                                <SiteBlocks.Provider value={siteBlocking}>
                                                    <ShowsVersion.Provider value={showVersion}>
                                                        <Names.Provider value={naming}><DraftsContext.Provider value={drafts}><Saves.Provider value={saving}><Rows.Provider value={rows}><Pins.Provider value={pinning}>{children}</Pins.Provider></Rows.Provider></Saves.Provider></DraftsContext.Provider></Names.Provider>
                                                    </ShowsVersion.Provider>
                                                </SiteBlocks.Provider>
                                            </Blocks.Provider>
                                        </Embeds.Provider>
                                    </Moving.Provider>
                                </Pendings.Provider>
                            </Withdrawn.Provider>
                        </Goings.Provider>
                    </Uploads.Provider>
                </Opens.Provider>
            </Visits.Provider>
        </Publications.Provider>
    );
}

// An object embedded in another's text, as a card: who wrote it, when, and what
// it said at the version embedded. Its own embeds are shown by their words, so
// that a card is never inside a card.
// `passage` is the words a reply is about, checked against the version shown:
// they are shown in place of the text, which a reply about part of it does
// not need.
function Quoted({ publication, passage }: { publication: Publication; passage?: string }) {
    const read = useContext(Publications);
    const onOpen = useContext(Opens);
    const gone = useContext(Goings);
    const [opening, setOpening] = useState(false);
    const [unopened, setUnopened] = useState(false);
    const object = publication.memeplex!;
    // What the reader withdrew is withdrawn from when they did, though the indexer shows it until that is anchored.
    const taken = useContext(Withdrawn);
    const withdrawn = publication.state === 'withdrawn' || taken.dids.has(publication.did ?? '');

    const open = async () => {
        setOpening(true);
        setUnopened(false);
        try {
            const from = gone();
            const now = await asItIs(read, publication.did!);

            if (gone() !== from) {
                return;
            }
            if (now) {
                onOpen?.(now);
            }
            else {
                setUnopened(true);
            }
        }
        finally {
            setOpening(false);
        }
    };

    const opens = Boolean(onOpen && !withdrawn && publication.did);

    // A click on the card is the card's: it opens what the card shows where
    // that can be opened, and never what the card is in.
    return (
        <Collapsed publication={publication} what={whatIs(object)}>
            <div
                className={opens ? 'quoted opens' : 'quoted'}
                onClick={event => {
                    if (onItself(event)) {
                        event.stopPropagation();
                        if (opens && !opening) {
                            open();
                        }
                    }
                }}
            >
                <header>
                    <Identity did={object.author} />
                    {/* The time is the link to what is shown, which the keyboard and a new tab open it by. */}
                    {opens
                        ? <a className="when" href={pathOf({ publication: publication.did! })} title="Link to this"><time title={anchoredWhen(publication)}>{when(publication)}</time></a>
                        : <time title={anchoredWhen(publication)}>{when(publication)}</time>}
                </header>
                <Labels publication={publication} />
                <Stated object={object} />
                <Titled object={object} />
                {passage !== undefined ? <Quote exact={passage} /> : <Body object={object} preview={publication.preview} embeds={false} />}
                {withdrawn && <p className="muted note">Its author has since withdrawn this.</p>}
                {unopened && <p role="alert" className="error">It cannot be opened as it is. Refresh, and try once more.</p>}
            </div>
        </Collapsed>
    );
}

// What a boost is of, or nothing for an object that is not a boost: a post
// with no words of its own that names another, and the version of it.
const boosted = (object: NonNullable<Publication['memeplex']>): { did: string; version?: string } | undefined =>
    (object.kind === 'post' && object.text === undefined && object.content === undefined && typeof object.target === 'string'
        ? { did: object.target, version: typeof object.targetVersion === 'string' ? object.targetVersion : undefined }
        : undefined);

// A boost, shown as what it passes on: the post it is of, as that post is
// shown, under a line saying who boosted it.
//
// A boost is of one version of a post, and that version is what is shown,
// whatever the post says since. A boost of a boost is of one version of that
// boost, so the whole way to the post is fixed as well.
//
// `waiting` is a boost of the reader's that its chain has not anchored, which
// says so in the tooltip on the line saying who boosted it.
function Boost({ publication, target, onOpen, onWithdraw, waiting, unread }: {
    publication: Publication; target: { did: string; version?: string }; onOpen?: (publication: Publication) => void; onWithdraw?: () => void;
    waiting?: boolean; unread?: boolean;
}) {
    const read = useContext(Publications);
    const reads = useContext(Reads);
    const gone = useContext(Goings);
    // What was found for the boost named: the post as it was, that its version
    // is not in its history, or nothing the indexer can show.
    const [held, setHeld] = useState<{ of: string; found: Publication | 'no-revision' | null; did: string } | undefined>(undefined);
    const [opening, setOpening] = useState(false);
    // Whether the post could not be opened as it is when that was asked.
    const [unopened, setUnopened] = useState(false);
    const author = publication.memeplex!.author;
    const { did, version } = target;
    const of = `${did} ${version ?? ''}`;
    const rows = useContext(Rows);

    // The row's counts are read with the rest of the list's, before the post
    // is. Once the row is shown, it reads them itself with the list.
    const listed = Boolean(onOpen);
    const rowsApi = rows?.api;
    const rowShown = useRef(false);
    // A read ahead that the row has yet to take, which is given back where the row will not be shown.
    const reserved = useRef<{ api: Api; did: string } | null>(null);
    const release = () => {
        reserved.current?.api.unlisted(reserved.current.did);
        reserved.current = null;
    };

    useEffect(() => {
        if (rowsApi && listed && !rowShown.current) {
            rowsApi.listedResponses(did, true).catch(() => undefined);
            reserved.current = { api: rowsApi, did };
        }

        return release;
    }, [rowsApi, listed, did]);

    useEffect(() => {
        let current = true;
        // Follows boosts of boosts, each at the version the one before names,
        // no further than a few and never to one already seen.
        const find = async (): Promise<{ found: Publication | 'no-revision' | null; did: string }> => {
            const seen = new Set<string>();
            let next: { did: string; version?: string } = { did, version };

            for (let depth = 0; read && next.version && depth < BOOST_DEPTH && !seen.has(`${next.did} ${next.version}`); depth += 1) {
                seen.add(`${next.did} ${next.version}`);
                const found = await read.at(next.did, next.version);

                if (found === 'no-revision' || !found) {
                    return { found: found ?? null, did: next.did };
                }

                const further = found.memeplex ? boosted(found.memeplex) : undefined;

                if (!further) {
                    return { found, did: next.did };
                }
                next = further;
            }

            return { found: null, did: next.did };
        };

        find().then(
            answer => { if (current) setHeld({ of, ...answer }); },
            () => { if (current) setHeld({ of, found: null, did }); },
        );

        return () => { current = false; };
    }, [read, did, version, of, reads]);

    // What was read for another boost is not this one's. What was read for
    // this one stays while it is read anew.
    const answer = held?.of === of ? held : undefined;
    const shown = answer && answer.found && answer.found !== 'no-revision' && answer.found.memeplex ? answer.found : undefined;
    const address = answer?.did ?? did;
    const taken = useContext(Withdrawn);
    const withdrawn = shown?.state === 'withdrawn' || taken.dids.has(shown?.did ?? '');

    // The post is opened as it is, which is what there is to read and answer.
    // The version boosted is not opened in its place: an answer would be to a
    // version the post may have left behind, or to a post since withdrawn.
    const open = async () => {
        setOpening(true);
        setUnopened(false);
        try {
            const from = gone();
            const now = await asItIs(read, shown!.did!);

            if (gone() !== from) {
                return;
            }
            if (now) {
                onOpen?.(now);
            }
            else {
                setUnopened(true);
            }
        }
        finally {
            setOpening(false);
        }
    };

    const opens = Boolean(onOpen && shown && !withdrawn);

    rowShown.current = opens;
    // The row takes what was read ahead for the post it is under, or, where no
    // row is shown for it, that is given back.
    useEffect(() => {
        if (opens && shown?.did === did) {
            reserved.current = null;
        }
        else if (answer) {
            release();
        }
    });

    return (
        <article
            className={['post', 'boost', ...(opens ? ['opens'] : []), ...(unread ? ['unread'] : [])].join(' ')}
            onClick={event => { if (opens && !opening && onItself(event)) { open(); } }}
        >
            <p className="boosted" title={waiting ? WAITS : undefined}>
                {unread && <span className="new">New</span>}
                <Identity did={author} />
                <span>boosted</span>
                <time title={anchoredWhen(publication)}>{when(publication)}</time>
            </p>
            {answer === undefined && <p className="muted">Reading the post.</p>}
            {answer && !shown && (
                <p className="muted">
                    {answer.found === 'no-revision' ? 'The version boosted is no longer in the history of ' : 'The post cannot be shown: '}
                    <span className="mono" title={address}>{short(address)}</span>
                </p>
            )}
            {shown && (
                <Collapsed publication={shown} what={whatIs(shown.memeplex!)}>
                    <div className="original">
                        <header>
                            <Identity did={shown.memeplex!.author} />
                            <a className="when" href={pathOf({ publication: address })} title="Link to this"><time title={anchoredWhen(shown)}>{when(shown)}</time></a>
                        </header>
                        <Labels publication={shown} />
                        <Stated object={shown.memeplex!} />
                        <Titled object={shown.memeplex!} />
                        <Body object={shown.memeplex!} preview={shown.preview} />
                        {withdrawn && <p className="muted note">Its author has since withdrawn this post.</p>}
                    </div>
                </Collapsed>
            )}
            {/* What is done from the row is done to the post boosted, as it is shown here. */}
            {onOpen && shown && !withdrawn && <Row publication={shown} unboost={onWithdraw} />}
            {unopened && <p role="alert" className="error">The post cannot be opened as it is. Refresh, and try once more.</p>}
            {/* Where the row is shown, its Boost undoes the boost. Without it, as when the post was withdrawn, this does: in a list, only once the post is read, since until then whether there is a row is not known. */}
            {onWithdraw && (!onOpen || (answer !== undefined && !(shown && !withdrawn))) && <footer><button className="quiet" onClick={onWithdraw}>Undo boost</button></footer>}
        </article>
    );
}

// A row of tabs, of which one is chosen: it is the one in the order the Tab
// key follows, and the arrow keys move between them. `panel` is the id of what
// the tabs choose between.
function Tabs<T extends string>({ label, tabs, selected, onSelect, panel }: {
    label: string; tabs: [T, string][]; selected: T; onSelect: (tab: T) => void; panel: string;
}) {
    const buttons = useRef<Partial<Record<T, HTMLButtonElement | null>>>({});

    return (
        <div role="tablist" aria-label={label} className="tabs">
            {tabs.map(([tab, name], index) => (
                <button
                    key={tab}
                    role="tab"
                    className="quiet"
                    aria-selected={selected === tab}
                    aria-controls={panel}
                    tabIndex={selected === tab ? 0 : -1}
                    ref={element => { buttons.current[tab] = element; }}
                    onClick={() => onSelect(tab)}
                    onKeyDown={event => {
                        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;

                        if (step) {
                            const [next] = tabs[(index + step + tabs.length) % tabs.length];

                            event.preventDefault();
                            onSelect(next);
                            buttons.current[next]?.focus();
                        }
                    }}
                >
                    {name}
                </button>
            ))}
        </div>
    );
}

// What a reply answers, shown above the reply where it is read apart from its
// thread: the post or reply it is to, as that was at the version answered.
// What a quote post quotes is shown the same way, under its text, with no `lead`.
function Answered({ did, version, passage, lead = 'Replying to' }: { did: string; version?: string; passage?: unknown; lead?: string }) {
    const read = useContext(Publications);
    const reads = useContext(Reads);
    const [held, setHeld] = useState<{ of: string; found: Publication | 'no-revision' | null; exact?: string } | undefined>(undefined);
    const of = `${did} ${version ?? ''} ${JSON.stringify(passage ?? null)}`;

    useEffect(() => {
        let current = true;

        (read && version ? read.at(did, version) : Promise.resolve(undefined)).then(
            async found => {
                const exact = found && found !== 'no-revision' && passage !== undefined ? await quoted(read?.body, found, passage) : undefined;

                if (current) setHeld({ of, found: found ?? null, ...(exact !== undefined ? { exact } : {}) });
            },
            () => { if (current) setHeld({ of, found: null }); },
        );

        return () => { current = false; };
    }, [read, reads, did, version, passage, of]);

    const found = held?.of === of ? held.found : undefined;

    return (
        <div className="answered">
            {lead && <p className="muted">{lead}</p>}
            {found === undefined && <p className="muted">Reading what it answers.</p>}
            {found === 'no-revision' && <p className="muted">A version that is no longer in the history of <span className="mono" title={did}>{short(did)}</span></p>}
            {found === null && <p className="muted"><span className="mono" title={did}>{short(did)}</span>, which cannot be shown</p>}
            {found && found !== 'no-revision' && found.memeplex && <div className="embed card"><Quoted publication={found} passage={held?.exact} /></div>}
        </div>
    );
}

// The words of a version that a passage is about, where the passage holds in
// the version's source text: its body, read from the node, or its text. A
// passage that does not hold is not shown.
async function quoted(body: Reading['body'], publication: Publication, passage: unknown): Promise<string | undefined> {
    const object = publication.memeplex;
    const cid = (object?.content as { cid?: unknown } | undefined)?.cid;
    const source = typeof object?.text === 'string'
        ? object.text
        : typeof cid === 'string' && object?.kind !== 'collection' && body ? await body(cid).catch(() => undefined) : undefined;

    return source !== undefined && passageIn(source, passage) ? (passage as Passage).exact : undefined;
}

// `answers` says whether a reply is shown with what it answers: it is where a
// reply is read apart from its thread, and not in the thread itself.
// What the menu of an open post offers for blocking its author in the
// current feed: Block, or Unblock. Nothing for a visitor or for the user's own post.
const blockItems = ({ me, hides, block }: Blocking, author: string) => (block && hides && author !== me
    ? [{ label: hides.has(author) ? 'Unblock' : 'Block', act: () => block(author, !hides.has(author)) }]
    : []);

function Post({ publication, onOpen, opened, onWithdraw, onMove, onRetract, onCollect, onPin, undo, full, answers, waiting, reader, past, unread, quote, under = false, bare = false, pending }: {
    publication: Publication; onOpen?: (publication: Publication) => void; opened?: boolean; onWithdraw?: () => Promise<string | void>;
    // Offers to pin the publication, the reader's own, to their profile, or
    // to unpin it where it is pinned.
    onPin?: { pinned: boolean; act: () => Promise<string | void> | void };
    // The words of its target that a response quotes, where its passage was
    // checked against the target's text, and how its place there is shown.
    quote?: { exact: string; onShow?: () => void };
    // Offers to move the post to another holder, where it is the reader's.
    onMove?: () => void;
    // Offers to add the publication, the reader's own, to one of their collections.
    onCollect?: () => void;
    // Offers to write a retraction of the version shown, where the post is the
    // reader's own and they can publish.
    onRetract?: () => void;
    // How a boost of the reader's own is undone, where it is listed.
    undo?: () => void; full?: Api; answers?: boolean;
    // Who is reading, where the post is open to them: a paper that lists them
    // is theirs to confirm.
    reader?: Me;
    // Whether it is an earlier version that is shown. How a paper's coauthors
    // stand is known of its latest, and is not said of another.
    past?: boolean;
    // Whether what is shown is an edit of the reader's own that its chain has
    // not anchored, which nobody else is shown yet.
    waiting?: boolean;
    // Whether the post is marked new on the timeline.
    unread?: boolean;
    // Whether it is listed under the publication it quotes, which is not shown again.
    under?: boolean;
    // Whether a listed publication goes without the row of actions, as a reply in its thread does.
    bare?: boolean;
    // The version that an edit of the reader's that waits is, as the node last
    // gave it, where one is shown and known.
    pending?: string;
}) {
    const object = publication.memeplex;
    // What is shown in place of the post's body: its text as its author wrote
    // it, where it has one, or its DID as the node resolves it.
    const [raw, setRaw] = useState<'source' | 'did'>();
    // Whether the open post shows where the version shown is anchored.
    const [anchor, setAnchor] = useState(false);
    const blocking = useContext(Blocks);
    const siteBlocking = useContext(SiteBlocks);
    const view = useContext(Passages);
    // The open post's text is marked for the version that the view is of, and
    // not while an edit of the reader's that it is not of is shown.
    const marking = opened && !waiting && view && view.did === publication.did && view.version === shownVersion(publication) ? view : undefined;

    if (publication.state === 'withdrawn' || !object) {
        return <article className="post muted">Withdrawn</article>;
    }

    const target = boosted(object);

    if (target) {
        return (
            <Collapsed publication={publication} what="Boost">
                <Boost publication={publication} target={target} onOpen={onOpen} onWithdraw={undo} unread={unread} />
            </Collapsed>
        );
    }

    // What else there is to do with a post is offered where it is open: to
    // withdraw it where that is the reader's to do, and to copy its address
    // in these pages, its DID, which another wallet or node resolves it by,
    // and what another text is given to show this version of it.
    const link = publication.did ? linkTo({ publication: publication.did }) : '';
    const written = object.text !== undefined || object.content !== undefined;
    // An open article, paper or collection, which a large screen shows wider (`.post.long`).
    const long = opened && (object.kind === 'paper' || object.kind === 'collection' || (object.text === undefined && object.content !== undefined));
    // The tooltip on its time, which says when it was anchored, or that an edit of the reader's waits.
    const at = waiting ? `${WAITS}. Until it is, others see this as it was.` : anchoredWhen(publication);
    const more = opened && publication.did ? [
        ...(onWithdraw ? [{ label: 'Withdraw', act: onWithdraw }] : []),
        ...(onMove ? [{ label: 'Move…', act: onMove }] : []),
        ...(onCollect ? [{ label: 'Add to collection…', act: onCollect }] : []),
        ...(onPin ? [{ label: onPin.pinned ? 'Unpin from profile' : 'Pin to profile', act: onPin.act }] : []),
        { label: 'Copy link', act: copying(link, `Could not copy. The link is ${link}`) },
        ...(shownVersion(publication) && !waiting
            ? [{ label: 'Copy embed', act: copying(embedFor(publication), `Could not copy. The embed is ${embedFor(publication)}`) }]
            : []),
        { label: 'Copy DID', act: copying(publication.did, `Could not copy. The DID is ${publication.did}`) },
        ...(written ? [{ label: raw === 'source' ? 'Hide source' : 'View source', act: () => setRaw(raw === 'source' ? undefined : 'source') }] : []),
        ...(full ? [{ label: raw === 'did' ? 'Hide DID' : 'View DID', act: () => setRaw(raw === 'did' ? undefined : 'did') }] : []),
        // A retraction names the version shown, so none is offered while an edit of the reader's waits.
        ...(onRetract && shownVersion(publication) && !waiting && object.author === blocking.me ? [{ label: 'Retract', act: onRetract }] : []),
        ...blockItems(blocking, object.author),
        ...siteBlockItems(siteBlocking, object.author, blocking.me),
    ] : null;

    return (
        <Collapsed publication={publication} what={whatIs(object)}>
            <article
                className={['post', ...(long ? ['long'] : []), ...(onOpen ? ['opens'] : []), ...(unread ? ['unread'] : [])].join(' ')}
                onClick={event => { if (onOpen && onItself(event)) { onOpen(publication); } }}
            >
                <header>
                    {unread && <span className="new">New</span>}
                    <Identity did={object.author} />
                    {!waiting && publication.versions.slice(0, (publication.current ?? 0) + 1).filter(each => each.outcome === 'attributed' && each.type !== 'delete').length > 1
                        && <span className="muted">edited</span>}
                    {/* The time is the link to this publication alone, as it is elsewhere. A plain
                        click on a listed reply's time opens its thread, as a click on the reply does. */}
                    {/* On an open post the time shows where the version shown is anchored, since a link would lead to this page. */}
                    {more && full && (
                        <button className="when" aria-expanded={anchor} onClick={() => setAnchor(!anchor)}>
                            <time title={at}>{when(publication)}</time>
                        </button>
                    )}
                    {!(more && full) && (publication.did
                        ? (
                            <a
                                className="when"
                                href={pathOf({ publication: publication.did })}
                                title="Link to this"
                                onClick={answers && onOpen && object.kind === 'reply'
                                    ? event => { if (plainClick(event)) { event.preventDefault(); event.stopPropagation(); onOpen(publication); } }
                                    : undefined}
                            >
                                <time title={at}>{when(publication)}</time>
                            </a>
                        )
                        : <time title={at}>{when(publication)}</time>)}
                    {more && <Menu items={more} />}
                </header>
                {anchor && more && full && <Anchor api={full} version={waiting ? pending : shownVersion(publication)} />}
                <Labels publication={publication} />
                <Stated object={object} open={opened} publishedIn={opened ? publication.publishedIn : undefined} />
                {answers && object.kind === 'reply' && typeof object.target === 'string' && (
                    <Answered did={object.target} version={typeof object.targetVersion === 'string' ? object.targetVersion : undefined} passage={object.passage} />
                )}
                {object.kind === 'reply' && typeof object.verdict === 'string' && object.verdict.trim() && <Verdict verdict={object.verdict.trim()} />}
                <Titled object={object} />
                {quote && <Quote exact={quote.exact} onShow={quote.onShow} />}
                {/* Of one revision: another's standings, and what the reader did about it, are not this one's. */}
                {object.kind === 'paper' && (
                    <Authors key={`${publication.did} ${shownVersion(publication)}`} publication={publication} api={full} reader={waiting ? undefined : reader} past={past} />
                )}
                {/* Where an edit of the reader's waits, what is shown is of that version. */}
                {raw === 'did' && more && full
                    ? <DidDocument api={full} version={waiting ? pending : shownVersion(publication)} />
                    : <Body object={object} preview={publication.preview} full={full} source={raw === 'source' && Boolean(more)} marking={raw === 'source' ? undefined : marking} />}
                {/* A quote post: what it quotes, under what its author says of it. */}
                {object.kind === 'post' && typeof object.target === 'string' && written && !under && (
                    <Answered did={object.target} version={typeof object.targetVersion === 'string' ? object.targetVersion : undefined} lead="" />
                )}
                {object.kind === 'collection' && opened && <Contents publication={publication} past={past} />}
                <OwnTags object={object} />
                {object.kind === 'paper' && full && <Downloads object={object} api={full} />}
                {onOpen && !bare && <Row publication={publication} />}
            </article>
        </Collapsed>
    );
}

// The DID that a version belongs to, as the node resolves it at that version,
// shown as JSON text that nothing renders, loads or follows. It is read when it
// is first shown and again for another version. A version is resolved without
// its DID, since a version shown under a publication's first DID may be one of
// a continuation.
function DidDocument({ api, version }: { api: Api; version?: string }) {
    const [read, setRead] = useState<{ version: string; text?: string }>();

    useEffect(() => {
        if (version === undefined) {
            return;
        }

        let live = true;

        api.resolution(version).then(
            document => { if (live) setRead({ version, text: document === undefined ? undefined : JSON.stringify(document, null, 4) }); },
            () => { if (live) setRead({ version }); },
        );

        return () => { live = false; };
    }, [api, version]);

    return (
        <section className="did-document" aria-label="DID document">
            <h4>DID document</h4>
            {version === undefined
                ? <p className="muted">The version you saved has not been read from the node yet.</p>
                : read?.version !== version
                    ? <p className="muted">Reading…</p>
                    : read.text === undefined
                        ? <p className="muted">Could not read this DID from the node.</p>
                        : <pre className="source">{read.text}</pre>}
        </section>
    );
}

// Where a version is anchored, as the node resolves it: the registry, and the
// block and transaction that anchored it where the node knows them. Every
// value is shown as text, and none is a link.
function Anchor({ api, version }: { api: Api; version?: string }) {
    const [read, setRead] = useState<{ version: string; document?: unknown }>();
    // A version keeps its ID when its chain anchors it, so Refresh reads it again.
    const reads = useContext(Reads);

    useEffect(() => {
        if (version === undefined) {
            return;
        }

        let live = true;

        api.resolution(version).then(
            document => { if (live) setRead({ version, document }); },
            () => { if (live) setRead({ version }); },
        );

        return () => { live = false; };
    }, [api, version, reads]);

    const field = (value: unknown, ...path: string[]): unknown => {
        let at = value;

        for (const key of path) {
            at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined;
        }

        return at;
    };
    const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value : typeof value === 'number' ? String(value) : undefined);

    let shown: ReactNode;

    if (version === undefined) {
        shown = <p className="muted">The version you saved has not been read from the node yet.</p>;
    } else if (read?.version !== version) {
        shown = <p className="muted">Reading…</p>;
    } else if (read.document === undefined) {
        shown = <p className="muted">Could not read this version from the node.</p>;
    } else {
        const document = read.document;
        // The chain that anchored the version: a version that moves the DID to
        // another registry is anchored on the one it moves from.
        const registry = text(field(document, 'didDocumentMetadata', 'timestamp', 'chain')) ?? text(field(document, 'didDocumentRegistration', 'registry'));
        const upper = field(document, 'didDocumentMetadata', 'timestamp', 'upperBound');
        const time = text(field(upper, 'timeISO'));
        const date = time ? new Date(time) : undefined;
        const lines = upper === undefined ? [] : [
            ['Anchored', date && !Number.isNaN(date.getTime()) ? date.toLocaleString() : undefined],
            ['Block', text(field(upper, 'height'))],
            ['Block hash', text(field(upper, 'blockid'))],
            ['Transaction', text(field(upper, 'txid'))],
        ].filter((line): line is [string, string] => line[1] !== undefined);

        shown = (
            <>
                <dl>
                    {registry && <><dt>Registry</dt><dd className="mono">{registry}</dd></>}
                    {lines.map(([name, value]) => <Fragment key={name}><dt>{name}</dt><dd className="mono">{value}</dd></Fragment>)}
                </dl>
                {lines.length === 0 && <p className="muted">Not anchored yet.</p>}
            </>
        );
    }

    return (
        <section className="anchor" aria-label="Anchor">
            <h4>Anchor</h4>
            {shown}
        </section>
    );
}

// The words of its target that a response is about, shown as text and never
// rendered. `onShow` shows where they are in the target, where they are marked.
function Quote({ exact, onShow }: { exact: string; onShow?: () => void }) {
    return (
        <blockquote className="passage-quote">
            {onShow ? <button className="link" title="Show this passage in the text" onClick={onShow}>{exact}</button> : exact}
        </blockquote>
    );
}

// Whether a string can be put in an address: one with an unpaired surrogate
// cannot.
const encodable = (text: string) => {
    try {
        encodeURIComponent(text);

        return true;
    }
    catch {
        return false;
    }
};

// The tags a publication's author gave it, each a link to the page of the
// publications with that tag. Tags others applied are badges, not these.
function OwnTags({ object }: { object: NonNullable<Publication['memeplex']> }) {
    const tags = Array.isArray(object.tags) ? [...new Set(object.tags.filter((tag): tag is string => typeof tag === 'string' && tag !== ''))] : [];

    if (tags.length === 0) {
        return null;
    }

    return (
        <p className="own-tags" aria-label="Tags">
            {tags.map(tag => (encodable(tag)
                ? <a key={tag} className="own tag-link" href={pathOf({ tag })}>#{tag}</a>
                // A tag with an unpaired surrogate cannot be put in an address.
                : <span key={tag} className="tag-link">#{tag}</span>))}
        </p>
    );
}

// What a relation states, before the object it names: "Translation of" a
// publication, "Corrects" one, and so on.
const RELATION_WORDS: Record<Relation, string> = {
    'translation-of': 'Translation of',
    corrects: 'Corrects',
    retracts: 'Retracts',
    uses: 'Uses',
    'part-of': 'Part of',
};

// The kinds that state relations.
const RELATING = ['post', 'paper', 'collection'];

// The relations a post, a paper or a collection states, as far as they have the
// shape the schema gives them. Any other kind states none.
const relationsIn = (object: NonNullable<Publication['memeplex']> | undefined): RelationEntry[] =>
    (object && RELATING.includes(object.kind) && Array.isArray(object.relations)
        ? object.relations.filter((each): each is RelationEntry => typeof each?.target === 'string' && typeof each?.targetVersion === 'string'
            && (RELATIONS as readonly unknown[]).includes(each?.relation))
        : []);

// How a link to an object asks for one of its versions to be shown when the
// link is followed. The address names the object alone.
const ShowsVersion = createContext<((did: string, version: string) => void) | undefined>(undefined);

// The collection the reader is walking, which the address names as
// `p/<DID>/in/<collection DID>`, if any.
const Walking = createContext<string | undefined>(undefined);

// What a publication is called where another names it: its title, or its
// shortened DID where it has none or cannot be read.
const nameOf = (did: string, found?: Publication) => {
    const title = found?.memeplex?.title;

    return typeof title === 'string' && title.trim() ? title.trim() : short(did);
};

// How the objects relations name are read: each DID once for each `api`,
// however many relations name it, and while a read of it is out. A new `api`
// reads anew, so that what its feed hides is applied.
const Names = createContext<((did: string) => Promise<Publication | undefined>) | undefined>(undefined);

// Runs `run` for at most `atOnce` arguments at a time; the others wait their turn.
export function bounded<A, R>(run: (argument: A) => Promise<R>, atOnce: number): (argument: A) => Promise<R> {
    let running = 0;
    const waiting: (() => void)[] = [];
    // A finished run hands its place to the next waiting, so that no new call takes it in between.
    const take = () => (running < atOnce ? (running += 1, Promise.resolve()) : new Promise<void>(resolve => waiting.push(resolve)));
    const give = () => {
        const next = waiting.shift();

        if (next) {
            next();
        }
        else {
            running -= 1;
        }
    };

    return async argument => {
        await take();
        try {
            return await run(argument);
        }
        finally {
            give();
        }
    };
}

// The members a collection's contents give with their publications, by DID.
const membersIn = (entries: ContentsEntry[] = []): Map<string, Publication> => new Map(entries.flatMap(entry => [
    ...(entry.did && entry.publication ? [[entry.did, entry.publication] as const] : []),
    ...membersIn(entry.entries),
]));

// A reader of publications by DID that asks once for each DID, and asks again
// for one whose read failed.
export function namesOf(read: (did: string) => Promise<Publication | undefined>): (did: string) => Promise<Publication | undefined> {
    const asked = new Map<string, Promise<Publication | undefined>>();

    return did => {
        let found = asked.get(did);

        if (!found) {
            found = read(did);
            asked.set(did, found);
            // One not found, or not read, is asked about again: it may be found later.
            found.then(
                value => { if (value === undefined) asked.delete(did); },
                () => asked.delete(did),
            );
        }

        return found;
    };
}

// The object a relation names, as it is now: read once for each `api`.
// Undefined until it has been read, null where it cannot be.
function useNow(did: string): Publication | null | undefined {
    const read = useContext(Names);
    const [held, setHeld] = useState<{ of: string; found: Publication | null } | undefined>(undefined);

    useEffect(() => {
        let current = true;

        (read ? read(did) : Promise.resolve(undefined)).then(
            found => { if (current) setHeld({ of: did, found: found?.memeplex ? found : null }); },
            () => { if (current) setHeld({ of: did, found: null }); },
        );

        return () => { current = false; };
    }, [read, did]);

    return held?.of === did ? held.found : undefined;
}

// The object a relation names, by its title, and whether the version named is
// an earlier one than the object shows now. As a link, it opens the object at
// the version named, whichever version of it was shown before.
//
// A collection that a `part-of` names is named and opened as it is now:
// membership follows the collection, whichever of its versions the relation
// names, as the index decides it (`statesPartOf`), so a collection that has
// changed since is not "an earlier version" of itself.
function RelationTarget({ did, version, linked = true, whole = false }: { did: string; version: string; linked?: boolean; whole?: boolean }) {
    const now = useNow(did);
    const showVersion = useContext(ShowsVersion);
    const earlier = !whole && now ? shownVersion(now) !== version : false;
    const name = <>{earlier && 'an earlier version of '}<MathLine text={nameOf(did, now ?? undefined)} /></>;

    if (!linked) {
        return <span title={did}>{name}</span>;
    }

    return (
        <a
            className="own"
            href={pathOf({ publication: did })}
            title={did}
            // The pages follow the link; the version to show is said first.
            onClick={event => { if (!whole && plainClick(event)) { showVersion?.(did, version); } }}
        >
            {name}
        </a>
    );
}

// A `part-of` line, left out where the open publication already names the
// collection under "In …" (`publishedIn`, by the collection's first DID).
function PartOf({ each, shown }: { each: RelationEntry; shown: ReadonlySet<string> }) {
    const now = useNow(each.target);
    const first = now?.chain?.[0] ?? now?.did ?? each.target;

    if (shown.has(each.target) || shown.has(first)) {
        return null;
    }

    return <p className="muted note relation">{RELATION_WORDS[each.relation]} <RelationTarget did={each.target} version={each.targetVersion} whole /></p>;
}

// The relations a publication states, each in plain words with a link to what
// it names: one line each where the publication is open, and all on one line
// where it is listed or in a card.
//
// Where it is open, `publishedIn` names the collections shown under "In …",
// whose `part-of` lines would say the same again.
function Stated({ object, open = false, publishedIn }: { object: NonNullable<Publication['memeplex']>; open?: boolean; publishedIn?: PublishedIn[] }) {
    const relations = relationsIn(object);

    if (relations.length === 0) {
        return null;
    }

    const entry = (each: RelationEntry) => <>{RELATION_WORDS[each.relation]} <RelationTarget did={each.target} version={each.targetVersion} whole={each.relation === 'part-of'} /></>;
    const shown = new Set((publishedIn ?? []).map(each => each.did));

    return open
        ? (
            <>
                {relations.map(each => (each.relation === 'part-of'
                    ? <PartOf key={`${each.relation} ${each.target} ${each.targetVersion}`} each={each} shown={shown} />
                    : <p key={`${each.relation} ${each.target} ${each.targetVersion}`} className="muted note relation">{entry(each)}</p>))}
            </>
        )
        : (
            <p className="muted note relation">
                {relations.map((each, index) => <span key={`${each.relation} ${each.target} ${each.targetVersion}`}>{index > 0 && '; '}{entry(each)}</span>)}
            </p>
        );
}

// A link to a publication by its title. With `version`, following it shows
// that version. With `named`, the title a collection's entry gives it, which
// is used in place of its own.
function PublicationLink({ did, version, within, named }: { did: string; version?: string; within?: string; named?: string }) {
    const now = useNow(did);
    const showVersion = useContext(ShowsVersion);

    return (
        <a
            className="own"
            href={pathOf(within ? { publication: did, within } : { publication: did })}
            title={did}
            // The pages follow the link; the version to show is said first.
            onClick={event => { if (version && plainClick(event)) { showVersion?.(did, version); } }}
        >
            <MathLine text={named?.trim() || nameOf(did, now ?? undefined)} />
        </a>
    );
}

// What the author of a publication stated about it in other publications of
// theirs, shown on it: its translations and its corrections. A retraction is
// shown apart, at the top (`Retracted`). Uses and parts are listed only with
// everyone else's relations.
function AuthorRelated({ related }: { related: Related[] }) {
    const of = (relation: Relation) => [...new Set(related.filter(each => each.relation === relation).map(each => each.did))];
    const line = (words: string, dids: string[]) => dids.length > 0 && (
        <p className="muted note related">
            {words}{' '}
            {dids.map((did, index) => <span key={did}>{index > 0 && ', '}<PublicationLink did={did} /></span>)}
        </p>
    );

    return (
        <>
            {line('Translations:', of('translation-of'))}
            {line('Corrected in', of('corrects'))}
        </>
    );
}

// The notice that a publication's own author retracted it, with a link to the
// retraction. The publication stays readable.
function Retracted({ related }: { related: Related[] }) {
    const by = [...new Set(related.filter(each => each.relation === 'retracts').map(each => each.did))];

    return by.length > 0
        ? (
            <p role="note" className="retracted">
                The author retracted this:{' '}
                {by.map((did, index) => <span key={did}>{index > 0 && ', '}<PublicationLink did={did} /></span>)}
            </p>
        )
        : null;
}

// The DID or the version a pasted link to a publication names: a DID, an
// address of these pages (`p/<DID>`, on any site), or an embed's short form,
// `v:<versionId>`, alone or as Markdown. Nothing for anything else.
export function relationTargetIn(written: string, base = window.location.href): { did: string } | { versionId: string } | undefined {
    const text = written.trim();
    const version = /^v:(b[a-z2-7]{20,})$/.exec(text) ?? /^!\[[^\]\n]*\]\(v:(b[a-z2-7]{20,})\)$/.exec(text);

    if (version) {
        return { versionId: version[1] };
    }
    if (FEED_DID.test(text)) {
        return { did: text };
    }

    let path: string;

    try {
        path = decodeURIComponent(new URL(text, base).pathname);
    }
    catch {
        return undefined;
    }

    const did = /(?:^|\/)p\/([^/]+)(?:\/[^/]*)*$/.exec(path)?.[1];

    return did !== undefined && FEED_DID.test(did) ? { did } : undefined;
}

// The relations a publication being written or edited states, each with
// Remove, and a way to add one: a link to a publication, a DID or an embed,
// and the relation. The version named is the one the indexer shows now, read
// when the entry is added, or the one an embed names.
//
// Most publications state no relation, so the controls for adding one stay
// closed behind an "Add relation" button until the user opens them, and close
// again after each add. No relation is preselected.
//
// An entry is added to the list as it is when its lookup ends, so a removal
// made meanwhile stays made. `onAdding` tells the form while a lookup is out,
// so that nothing is sent without the entry, and a lookup that ends after the
// field is put away adds nothing.
function RelationsField({ api, value, onChange, onAdding, disabled = false }: {
    api: Api; value: RelationEntry[]; onChange: (change: (relations: RelationEntry[]) => RelationEntry[]) => void;
    onAdding?: (adding: boolean) => void; disabled?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const [written, setWritten] = useState('');
    const [relation, setRelation] = useState<Relation | ''>('');
    const [adding, setAdding] = useState(false);
    const [problem, setProblem] = useState('');
    const full = value.length >= MAX_RELATIONS;
    const here = useRef(true);
    // Opening and closing the row removes the button that had focus, so focus
    // moves to the row's first control when it opens, and back to "Add relation"
    // when it closes. At the limit there is no "Add relation", so the last
    // enabled button in the field takes focus instead.
    const box = useRef<HTMLFieldSetElement>(null);
    const chooser = useRef<HTMLSelectElement>(null);
    const opener = useRef<HTMLButtonElement>(null);
    const focusNext = useRef<'row' | 'opener' | undefined>(undefined);

    useEffect(() => {
        here.current = true;

        return () => { here.current = false; };
    }, []);
    useEffect(() => { onAdding?.(adding); }, [onAdding, adding]);
    useEffect(() => {
        const target = focusNext.current;

        if (!target) {
            return;
        }
        focusNext.current = undefined;
        if (target === 'row') {
            chooser.current?.focus();
        }
        else {
            const buttons = [...(box.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])];

            (opener.current ?? buttons[buttons.length - 1])?.focus();
        }
    }, [open, value.length]);

    const openRow = () => {
        focusNext.current = 'row';
        setOpen(true);
    };

    const add = async () => {
        setProblem('');
        if (full) {
            setProblem(`A publication states ${MAX_RELATIONS} relations at most.`);
            return;
        }

        if (!relation) {
            setProblem('Choose a relation.');
            return;
        }

        const named = relationTargetIn(written);

        if (!named) {
            setProblem('That is not a link to a publication, a DID or an embed.');
            return;
        }
        setAdding(true);
        try {
            let entry: RelationEntry | undefined;

            if ('versionId' in named) {
                const did = await api.owner(named.versionId);

                entry = did ? { relation, target: did, targetVersion: named.versionId } : undefined;
            }
            else {
                const found = await api.publication(named.did);
                const version = found?.state === 'published' ? shownVersion(found) : undefined;

                entry = version ? { relation, target: named.did, targetVersion: version } : undefined;
            }
            if (!here.current) {
                return;
            }
            if (!entry) {
                setProblem('Nothing published could be found there.');
                return;
            }

            const found = entry;
            const same = (each: RelationEntry) => each.relation === found.relation && each.target === found.target && each.targetVersion === found.targetVersion;

            if (value.some(same)) {
                setProblem('That relation is listed already.');
                return;
            }
            onChange(now => (now.some(same) || now.length >= MAX_RELATIONS ? now : [...now, found]));
            setWritten('');
            setRelation('');
            focusNext.current = 'opener';
            setOpen(false);
        }
        catch (failure) {
            if (here.current) {
                setProblem(message(failure));
            }
        }
        finally {
            if (here.current) {
                setAdding(false);
            }
        }
    };

    const close = () => {
        focusNext.current = 'opener';
        setOpen(false);
        setWritten('');
        setRelation('');
        setProblem('');
    };

    if (value.length === 0 && !open) {
        return (
            <p className="adding relations">
                <button ref={opener} type="button" className="quiet" disabled={disabled} onClick={openRow}>Add relation</button>
            </p>
        );
    }

    return (
        <fieldset ref={box} className="relations">
            <legend>Relations</legend>
            {value.length > 0 && (
                <ul>
                    {value.map((each, index) => (
                        <li key={`${each.relation} ${each.target} ${each.targetVersion}`}>
                            {RELATION_WORDS[each.relation]} <RelationTarget did={each.target} version={each.targetVersion} linked={false} whole={each.relation === 'part-of'} />{' '}
                            <button
                                type="button"
                                className="quiet"
                                disabled={disabled}
                                aria-label={`Remove relation ${index + 1}`}
                                onClick={() => onChange(now => now.filter(other => !(other.relation === each.relation && other.target === each.target && other.targetVersion === each.targetVersion)))}
                            >
                                Remove
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {open ? (
                <p className="adding">
                    <label className="inline">
                        Relation
                        <select ref={chooser} value={relation} disabled={disabled || adding} onChange={event => setRelation(event.target.value as Relation | '')}>
                            <option value="" disabled>Choose…</option>
                            {RELATIONS.map(each => <option key={each} value={each}>{RELATION_WORDS[each]}</option>)}
                        </select>
                    </label>{' '}
                    <label className="inline">
                        Publication
                        <input value={written} disabled={disabled || adding} placeholder="A link, a DID or an embed" onChange={event => setWritten(event.target.value)} />
                    </label>{' '}
                    <button type="button" className="quiet" disabled={disabled || adding || full || !relation || !written.trim()} onClick={add}>Add</button>
                    <button type="button" className="quiet" disabled={adding} onClick={close}>Cancel</button>
                </p>
            ) : !full && (
                <p className="adding">
                    <button ref={opener} type="button" className="quiet" disabled={disabled} onClick={openRow}>Add relation</button>
                </p>
            )}
            {full && <p className="muted">A publication states {MAX_RELATIONS} relations at most.</p>}
            {problem && <p role="alert" className="error">{problem}</p>}
        </fieldset>
    );
}

// The relations as an object's field: none is no field.
const relationsField = (relations: RelationEntry[]) => {
    if (relations.length > MAX_RELATIONS) {
        throw new Error(`A publication states ${MAX_RELATIONS} relations at most.`);
    }

    return relations.length > 0 ? { relations } : {};
};

// Collections (#2006): a collection holds a title, an optional subtitle and
// summary, and a document of entries, each a member by DID or a heading with
// entries under it. The Memepool service builds and stores the document; the
// indexer reads it back and gives a collection its contents. A member is
// published in a collection only where both say so: the collection lists it,
// and it states that it is part of the collection (`part-of`).

// The heading element for a heading in a collection's contents at a depth:
// the collection's own title is an h3.
const CONTENTS_HEADINGS = ['h4', 'h5', 'h6', 'h6'] as const;

// How many members a collection may list and still show every group of its
// contents open. Above it, only the first group starts open.
const CONTENTS_OPEN = 100;

// How many members entries list, at every depth.
const membersCount = (entries: ContentsEntry[]): number =>
    entries.reduce((count, entry) => count + (entry.did !== undefined ? 1 : 0) + membersCount(entry.entries ?? []), 0);

// The date a member leads with in a collection's contents. Where its author
// gives the day it was first published, that day, said as theirs, with when
// it was anchored beside it; otherwise the day it was anchored. Contents are
// listed in the order their author chose, never by either date.
function MemberDates({ publication }: { publication: Publication }) {
    const claimed = typeof publication.memeplex?.firstPublished === 'string' ? dayOf(publication.memeplex.firstPublished) : undefined;
    const time = publication.versions[0]?.position?.time;
    const anchored = time ? new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : undefined;

    return (
        <span className="dates">
            {claimed && <span className="claimed" title="Date the author gives for first publication">{claimed}</span>}
            {anchored && <span className={claimed ? 'anchored muted' : 'anchored'} title={anchoredWhen(publication)}>{claimed ? `anchored ${anchored}` : anchored}</span>}
        </span>
    );
}

// What a list shows of an article or paper under its title: its summary, or
// without one the excerpt the indexer made of its body (`preview`), and the
// first image its body embeds. A collection's contents show the same of a
// short post, which the indexer makes from its text. `otherwise` is shown
// where there is none.
function ListedPreview({ summary, excerpt, image, otherwise, source = false }: {
    summary?: string; excerpt?: string; image?: { did?: string; version: string; words: string }; otherwise?: ReactNode; source?: boolean;
}) {
    if (!summary && !excerpt && !image) {
        return <>{otherwise}</>;
    }

    return (
        <div className={image ? 'preview imaged' : 'preview'}>
            {image && <Thumbnail image={image} otherwise={!summary && !excerpt && otherwise} />}
            {summary && <Summary text={summary} source={source} />}
            {excerpt && <p className="text opening">{excerpt}</p>}
        </div>
    );
}

// The parts of `ListedPreview` a publication has.
const previewOf = (object: NonNullable<Publication['memeplex']>, preview?: Preview) => {
    const summary = typeof object.summary === 'string' && object.summary.trim() !== '' ? object.summary : undefined;

    return {
        summary,
        excerpt: !summary && typeof preview?.excerpt === 'string' && preview.excerpt !== '' ? preview.excerpt : undefined,
        image: preview?.image && typeof preview.image.version === 'string' ? preview.image : undefined,
    };
};

// One publication on a line of a collection: its date, its title as a link
// that opens it at `version`, where one is fixed, as part of `within`, and
// its author where that is not the collection's. A member whose author has
// not said that it is part of the collection is marked.
function MemberLine({ publication, did, version, named, within, author, confirmed }: {
    publication: Publication; did: string; version?: string; named?: string; within?: string; author?: string; confirmed: boolean;
}) {
    const showVersion = useContext(ShowsVersion);
    // What the reader withdrew is withdrawn from when they did, though the
    // indexer shows it until that is anchored. A withdrawn member is named,
    // as an embed of it is, and not linked.
    const taken = useContext(Withdrawn);
    const withdrawn = publication.state === 'withdrawn' || taken.dids.has(publication.did ?? did);
    const by = publication.memeplex?.author;
    const name = named || nameOf(did, publication);

    return (
        <span className="member-line">
            <MemberDates publication={publication} />{' '}
            {withdrawn
                ? <span title={did}><MathLine text={name} /></span>
                : (
                    <a
                        className="own"
                        href={pathOf({ publication: did, ...(within ? { within } : {}) })}
                        title={did}
                        // The pages follow the link; the version to show is said first.
                        onClick={event => { if (version && plainClick(event)) { showVersion?.(did, version); } }}
                    >
                        <MathLine text={name} />
                    </a>
                )}
            {version && <span className="muted"> (a fixed version)</span>}
            {typeof by === 'string' && by !== author && <>{' '}<span className="by">by <Identity did={by} /></span></>}
            {!confirmed && <span className="muted unconfirmed"> (not confirmed: its author has not marked it part of this collection)</span>}
            {withdrawn && <span className="muted note withdrawn"> Its author has since withdrawn this.</span>}
        </span>
    );
}

// A member the indexer gave without its publication, because the contents of
// a large collection were cut: a link that opens it, at the version its entry
// fixes, where it fixes one.
function OmittedMember({ entry, named, within }: { entry: ContentsEntry & { did: string }; named?: string; within?: string }) {
    const showVersion = useContext(ShowsVersion);

    return (
        <span className="member-line omitted">
            <a
                className="own"
                href={pathOf({ publication: entry.did, ...(within ? { within } : {}) })}
                title={entry.did}
                onClick={event => { if (entry.version && plainClick(event)) { showVersion?.(entry.did, entry.version); } }}
            >
                <MathLine text={named || short(entry.did)} />
            </a>
            {entry.version && <span className="muted"> (a fixed version)</span>}
            <span className="muted"> (not shown here: the collection is too large; open it to read it)</span>
        </span>
    );
}

// Text as a title is compared with another: its runs of white space as one
// space, and none at either end.
const spaced = (text: string) => text.replace(/\s+/g, ' ').trim();

// A member in a collection's contents, by the entry's title or the member's,
// with its date and, under it, its summary or excerpt and image. A member that
// is not published, or that the reader's feed leaves out, is a short line, and
// so is one the indexer gave without its publication. A short post's excerpt
// is left out where it repeats the entry's title, as it often does for a post
// that has no title of its own.
function ContentsMember({ entry, within, author }: { entry: ContentsEntry & { did: string }; within?: string; author?: string }) {
    const named = entry.title?.trim();

    if (entry.omitted) {
        return <OmittedMember entry={entry} named={named} within={within} />;
    }
    if (!entry.publication) {
        return <span className="muted absent" title={entry.did}><MathLine text={named || short(entry.did)} />: not published</span>;
    }

    const object = entry.publication.memeplex;
    const parts = object ? previewOf(object, entry.publication.preview) : undefined;
    const untitled = object?.kind === 'post' && !(typeof object.title === 'string' && object.title.trim());
    const excerpt = parts?.excerpt;
    const repeats = untitled && named && excerpt !== undefined && spaced(excerpt) === spaced(named);

    // Labelled as any listed publication is: a label that hides collapses it to one line.
    return (
        <Collapsed publication={entry.publication} what={entry.publication.memeplex ? whatIs(entry.publication.memeplex) : 'Post'}>
            <MemberLine publication={entry.publication} did={entry.did} version={entry.version} named={named} within={within} author={author} confirmed={Boolean(entry.confirmed)} />
            <Labels publication={entry.publication} />
            {parts && <ListedPreview {...parts} {...(repeats ? { excerpt: undefined } : {})} />}
        </Collapsed>
    );
}

// A section that folds, whose content is mounted only while it is open, so
// that nothing in a folded section, such as a thumbnail, is read before the
// reader opens it.
function Fold({ open: initially, className, summary, children }: { open: boolean; className?: string; summary: ReactNode; children: ReactNode }) {
    const [open, setOpen] = useState(initially);

    return (
        <details className={className} open={open} onToggle={event => setOpen(event.currentTarget.open)}>
            <summary>{summary}</summary>
            {open && children}
        </details>
    );
}

// A list of a collection's contents. A heading folds what is under it and
// says how many members that is. All start open in a small collection; in a
// larger one only the first heading of each list on the way to the first
// member does (`first`).
function ContentsList({ entries, depth, within, author, small, first }: {
    entries: ContentsEntry[]; depth: number; within?: string; author?: string; small: boolean; first: boolean;
}) {
    const Level = CONTENTS_HEADINGS[Math.min(depth, CONTENTS_HEADINGS.length) - 1];
    const firstHeading = entries.findIndex(entry => entry.did === undefined);

    return (
        <ul className="contents-list">
            {entries.map((entry, index) => {
                const key = `${index} ${entry.did ?? entry.title ?? ''}`;
                const below = (opening: boolean) => entry.entries && entry.entries.length > 0
                    && <ContentsList entries={entry.entries} depth={depth + 1} within={within} author={author} small={small} first={opening} />;

                if (entry.did === undefined) {
                    const count = membersCount(entry.entries ?? []);
                    const open = small || (first && index === firstHeading);

                    return (
                        <li key={key} className="contents-heading">
                            <Fold open={open} summary={<><Level><MathLine text={entry.title ?? ''} /></Level> <span className="muted count">{count === 1 ? '1 entry' : `${count} entries`}</span></>}>
                                {below(open)}
                            </Fold>
                        </li>
                    );
                }

                return (
                    <li key={key} className="contents-member">
                        <ContentsMember entry={entry as ContentsEntry & { did: string }} within={within} author={author} />
                        {below(first)}
                    </li>
                );
            })}
        </ul>
    );
}

// Whether contents list a collection, under any heading.
const nestsCollections = (entries: ContentsEntry[]): boolean =>
    entries.some(entry => entry.publication?.memeplex?.kind === 'collection' || nestsCollections(entry.entries ?? []));

// The contents of a collection as a tree, each heading folding what is under it.
function ContentsTree({ contents, within, author }: { contents: ContentsEntry[]; within?: string; author?: string }) {
    return (
        <nav className="contents" aria-label="Contents">
            <ContentsList entries={contents} depth={1} within={within} author={author} small={membersCount(contents) <= CONTENTS_OPEN} first />
        </nav>
    );
}

// The Markdown a collection's author wrote to present it, rendered as an
// article's text is. Its embeds of members are shown on one line each, from
// the contents the indexer gave, so that showing them reads nothing; an embed
// of anything else is read as any embed is. What it holds and the order it is
// read in still come from the contents, listed in full under it.
function Presentation({ text, contents, within, author }: { text: string; contents: ContentsEntry[]; within?: string; author?: string }) {
    const embeds = useContext(Embeds);
    // The members by DID, any object of a member's chain naming it, with what
    // the entry says of it, and by DID and version where an entry fixes one,
    // since a collection can list one DID at several versions; and the
    // versions of them the contents hold, which are shown without a read.
    // Whether an embed is of a member is decided by its DID, whatever version
    // it names.
    const { members, fixed, held } = useMemo(() => {
        const byDid = new Map<string, { did: string; version?: string; named?: string; confirmed: boolean }>();
        const byFixed = new Map<string, { did: string; version?: string; named?: string; confirmed: boolean }>();
        const byVersion = new Map<string, Publication>();
        const owners = new Map<string, string>();
        const walk = (entries: ContentsEntry[]) => {
            for (const entry of entries) {
                if (entry.did) {
                    const member = { did: entry.did, version: entry.version, named: entry.title?.trim() || undefined, confirmed: Boolean(entry.confirmed) };
                    const dids = new Set([entry.did, ...(entry.publication?.did ? [entry.publication.did] : []), ...(entry.publication?.chain ?? [])]);

                    for (const did of dids) {
                        if (!byDid.has(did)) {
                            byDid.set(did, member);
                        }
                        if (entry.version && !byFixed.has(`${did} ${entry.version}`)) {
                            byFixed.set(`${did} ${entry.version}`, member);
                        }
                    }

                    const version = entry.publication ? entry.version ?? shownVersion(entry.publication) : undefined;

                    if (entry.publication && version) {
                        for (const did of dids) {
                            byVersion.set(`${did} ${version}`, entry.publication);
                        }
                        owners.set(version, entry.did);
                    }
                }
                walk(entry.entries ?? []);
            }
        };

        walk(contents);
        return { members: byDid, fixed: byFixed, held: { byVersion, owners } };
    }, [contents]);
    const free = useCallback((address: string) => {
        const embed = embedOf(address);

        return embed !== undefined && (embed.did === undefined ? held.owners.has(embed.version) : held.byVersion.has(`${embed.did} ${embed.version}`));
    }, [held]);
    const embedding = useMemo<Embedding | undefined>(() => embeds && {
        ...embeds,
        object: (did, version) => {
            const publication = held.byVersion.get(`${did} ${version}`);

            return publication ? Promise.resolve(publication) : embeds.object(did, version);
        },
        owner: version => {
            const did = held.owners.get(version);

            return did ? Promise.resolve(did) : embeds.owner ? embeds.owner(version) : Promise.resolve(undefined);
        },
        // Every publication embedded is moderated as any embed is: labelled,
        // and collapsed by a label that hides. A member keeps the curator's
        // title for it and opens as part of the collection.
        card: (object, version) => {
            const publication = object as Publication;
            const dids = [publication.did, ...(publication.chain ?? [])].filter((did): did is string => Boolean(did));
            const member = dids.map(did => fixed.get(`${did} ${version}`)).find(Boolean) ?? dids.map(did => members.get(did)).find(Boolean);

            return (
                <Collapsed publication={publication} what={publication.memeplex ? whatIs(publication.memeplex) : 'Post'}>
                    <div className="compact">
                        <MemberLine
                            publication={publication}
                            did={member?.did ?? publication.did!}
                            version={member?.version}
                            named={member?.named}
                            within={member ? within : undefined}
                            author={author}
                            confirmed={member ? member.confirmed : true}
                        />
                        <Labels publication={publication} />
                    </div>
                </Collapsed>
            );
        },
    }, [embeds, held, members, fixed, within, author]);
    const count = membersCount(contents);

    return (
        <>
            <div className="presentation">
                <Embeds.Provider value={embedding}><Markdown text={text} free={free} /></Embeds.Provider>
            </div>
            <Fold open={false} className="all-entries" summary={count === 1 ? 'All 1 entry' : `All ${count} entries`}>
                <ContentsTree contents={contents} within={within} author={author} />
            </Fold>
        </>
    );
}

// The contents of a collection as the indexer gives them, which it does for
// the latest version only, once it has read the collection's document: the
// presentation its author wrote, where there is one, and otherwise the tree
// of its entries. Where this one was opened in a walk, each member opens as
// part of the collection the reader is walking. Otherwise each member opens
// as part of this collection only where it lists another collection, since
// only then does a walk give other neighbours than the member's own "In"
// line; in a collection of publications alone, a member opens by its DID.
function Contents({ publication, past = false }: { publication: Publication; past?: boolean }) {
    const walking = useContext(Walking);
    const within = walking ?? (publication.contents && nestsCollections(publication.contents) ? publication.did! : undefined);
    const author = typeof publication.memeplex?.author === 'string' ? publication.memeplex.author : undefined;

    if (past) {
        return <p className="muted">The contents are shown with the latest version.</p>;
    }
    if (publication.contents === undefined) {
        return <p className="muted">The contents have not been read yet, or cannot be used.</p>;
    }
    if (typeof publication.presentation === 'string' && publication.presentation.trim() !== '') {
        return <Presentation text={publication.presentation} contents={publication.contents} within={within} author={author} />;
    }
    if (publication.contents.length === 0) {
        return <p className="muted">Nothing is listed in this collection yet.</p>;
    }

    return <ContentsTree contents={publication.contents} within={within} author={author} />;
}

// Where the reader is in the collection they are walking: the collection, as
// a link, and the publications before and after this one when it and the
// collections in it are read depth first. Both keep to the walk.
function WalkLine({ walk }: { walk?: PublishedIn }) {
    if (!walk) {
        return null;
    }

    return (
        <p className="muted note in-collection walking">
            Reading <a className="own" href={pathOf({ publication: walk.did })} title={walk.did}><MathLine text={walk.title.trim() || short(walk.did)} /></a>
            {walk.previous && <>{' · '}Previous: <PublicationLink did={walk.previous} version={walk.previousVersion} within={walk.did} named={walk.previousTitle} /></>}
            {walk.next && <>{' · '}Next: <PublicationLink did={walk.next} version={walk.nextVersion} within={walk.did} named={walk.nextTitle} /></>}
        </p>
    );
}

// The collections a publication is published in, each as a link, with the
// members on either side of it in reading order. The collection being walked
// is left out: the walk's own line already names it, and its Previous and
// Next are the ones that keep to the walk.
function InCollections({ publishedIn: all, walk }: { publishedIn?: PublishedIn[]; walk?: PublishedIn }) {
    const publishedIn = all?.filter(each => each.did !== walk?.did);

    if (!publishedIn || publishedIn.length === 0) {
        return null;
    }

    return (
        <>
            {publishedIn.map(each => (
                <p key={each.did} className="muted note in-collection">
                    In <a className="own" href={pathOf({ publication: each.did })} title={each.did}><MathLine text={each.title.trim() || short(each.did)} /></a>
                    {each.previous && <>{' · '}Previous: <PublicationLink did={each.previous} version={each.previousVersion} named={each.previousTitle} /></>}
                    {each.next && <>{' · '}Next: <PublicationLink did={each.next} version={each.nextVersion} named={each.nextTitle} /></>}
                </p>
            ))}
        </>
    );
}

// One of an author's collections, as their Collections tab lists it: its
// title, which opens it, its subtitle, and when it was published. Where an
// edit of the reader's waits, it is shown as that edit left it.
function CollectionItem({ publication, waiting = false }: { publication: Publication; waiting?: boolean }) {
    const title = typeof publication.memeplex?.title === 'string' ? publication.memeplex.title.trim() : '';
    const subtitle = typeof publication.memeplex?.subtitle === 'string' ? publication.memeplex.subtitle.trim() : '';

    return (
        <article className="card collection-item">
            <a className="own" href={pathOf({ publication: publication.did! })}><MathLine text={title || 'Untitled collection'} /></a>{' '}
            {when(publication) && <span className="muted" title={waiting ? `${WAITS}. Until it is, others see this as it was.` : undefined}>{when(publication)}</span>}
            {subtitle && <MathText className="subtitle" text={subtitle} />}
        </article>
    );
}

// An entry of a collection in the editor: a member by DID, fixed at
// `version` where it is, or a heading. `key` names it while it is moved
// around. `own` says that it was added here and is a publication of the
// reader's that can state relations; `mark` that it is to state that it is
// part of the collection once the collection is saved.
interface Drafted {
    key: number;
    did?: string;
    version?: string;
    title: string;
    entries: Drafted[];
    own?: boolean;
    mark?: boolean;
    // Whether it was added here: what it takes to be published in the collection is said of it.
    added?: boolean;
}

// A place in the tree of entries: the index in each list, from the top.
type EntryPath = number[];

// The entries with the list under the entry at `parent` changed: the top list where `parent` is empty.
function changeUnder(list: Drafted[], parent: EntryPath, change: (siblings: Drafted[]) => Drafted[]): Drafted[] {
    if (parent.length === 0) {
        return change(list);
    }

    const [at, ...rest] = parent;

    return list.map((entry, index) => (index === at ? { ...entry, entries: changeUnder(entry.entries, rest, change) } : entry));
}

const entryAt = (list: Drafted[], path: EntryPath): Drafted => path.slice(1).reduce((entry, at) => entry.entries[at], list[path[0]]);

// How deep an entry's tree goes: 1 for an entry with nothing under it.
const depthOf = (entry: Drafted): number => 1 + Math.max(0, ...entry.entries.map(depthOf));

const countOf = (list: Drafted[]): number => list.reduce((count, entry) => count + 1 + countOf(entry.entries), 0);

const everyEntry = (list: Drafted[]): Drafted[] => list.flatMap(entry => [entry, ...everyEntry(entry.entries)]);

// The entries as the document lists them.
const documentEntries = (list: Drafted[]): CollectionEntry[] => list.map(entry => ({
    ...(entry.did ? { did: entry.did } : {}),
    ...(entry.version ? { version: entry.version } : {}),
    ...(entry.title.trim() ? { title: entry.title.trim() } : {}),
    ...(entry.entries.length > 0 ? { entries: documentEntries(entry.entries) } : {}),
}));

// Why the entries could not be saved, as the service would refuse them, or
// nothing where they can.
export function collectionProblem(entries: CollectionEntry[], text?: string): string | undefined {
    let count = 0;
    const walk = (list: CollectionEntry[], depth: number): string | undefined => {
        for (const entry of list) {
            count += 1;
            if (depth > COLLECTION_DEPTH) {
                return `Entries can be at most ${COLLECTION_DEPTH} levels deep.`;
            }
            if (entry.did === undefined && !entry.title) {
                return 'Each heading needs a title.';
            }
            if (entry.did === undefined && !entry.entries?.length) {
                return `The heading "${entry.title}" needs at least one entry under it.`;
            }
            if (entry.title !== undefined && Array.from(entry.title).length > ENTRY_TITLE) {
                return `A title in the contents is at most ${ENTRY_TITLE} characters.`;
            }

            const below = walk(entry.entries ?? [], depth + 1);

            if (below) {
                return below;
            }
        }

        return undefined;
    };
    const found = walk(entries, 1);

    if (found) {
        return found;
    }
    if (count > COLLECTION_ENTRIES) {
        return `A collection lists at most ${COLLECTION_ENTRIES} entries.`;
    }
    if (new TextEncoder().encode(JSON.stringify({ collection: 1, entries, ...(text !== undefined ? { text } : {}) })).length > COLLECTION_BYTES) {
        return 'The contents are too large to store.';
    }

    return undefined;
}

// The grants a site holds the reader's publications under: the one in force and the reader's others.
const grantsOf = (me: Me) => new Set([...(me.grant ? [me.grant] : []), ...me.others ?? []]);

// What the reader is told an object of theirs is called: its title at its last version, or its short DID.
const calledAt = (did: string, memeplex?: NonNullable<Publication['memeplex']>) =>
    (typeof memeplex?.title === 'string' && memeplex.title.trim() ? memeplex.title.trim() : short(did));

// A publication of the reader's as a change to it finds it: the object the
// service would change (`target`), which may be a continuation of it that
// waits, made in any browser, its last version there, and whether changing it
// continues it here, because this site does not hold it under one of the
// reader's grants. Or why it cannot be changed.
type Changing =
    | { did: string; target: string; last: { versionId: string; memeplex: NonNullable<Publication['memeplex']> }; continues: boolean; name: string }
    | { did: string; problem: string; name: string };

async function changing(api: Api, me: Me, did: string): Promise<Changing> {
    const target = await api.target(did).catch(() => undefined);

    if (!target) {
        return { did, name: short(did), problem: 'the site could not say which object a change to it would be made to' };
    }

    const last = await api.unanchored(target).catch(() => undefined);

    if (!last || last.memeplex.author !== me.did) {
        return { did, name: short(did), problem: 'it could not be read' };
    }

    return { did, target, last, continues: !grantsOf(me).has(String(last.memeplex.grant)), name: calledAt(did, last.memeplex) };
}

// What adding a publication to a collection writes: the collection's entries
// with it added, at the object a change to the collection is made to, and the
// publication as a change to it finds it; and what of the two it continues.
interface Adding {
    at: string;
    entries: CollectionEntry[];
    // The collection's presentation, kept as it is.
    text?: string;
    collection: { versionId: string; memeplex: NonNullable<Publication['memeplex']> };
    member: Extract<Changing, { target: string }>;
    title: string;
    continuing: { name: string; grant: unknown }[];
}

// What the reader is asked before changes that continue publications of
// theirs here: each by name, with who holds it.
const continuingThese = (these: { name: string; grant: unknown }[], doing: string) => {
    const held = these.map(each => `${each.name} is held ${heldBy(each.grant)}`).join('; ');
    const one = these.length === 1;

    return `${held}. ${doing} continues ${one ? 'it' : 'each of them'} here, under your grant to this site, `
        + `and ${one ? 'it' : 'they'} can no longer be changed where ${one ? 'it is' : 'they are'} held.`;
};

// Makes a publication of the reader's state that it is part of a collection:
// an edit of its last version at the object a change is made to, with the
// relation added. A collection is edited with the entries the service stores
// for it. Nothing is changed where it states that already.
async function markPartOf(api: Api, me: Me, member: Extract<Changing, { target: string }>, collection: string, version: string): Promise<void> {
    const object = member.last.memeplex;
    const relations = relationsIn(object);

    if (relations.some(each => each.relation === 'part-of' && each.target === collection)) {
        return;
    }
    if (relations.length >= MAX_RELATIONS) {
        throw new Error(`${member.name} states ${MAX_RELATIONS} relations already, so it was not marked part of the collection.`);
    }

    const stated = [...relations, { relation: 'part-of' as const, target: collection, targetVersion: version }];
    let changed: string | void;

    if (object.kind === 'collection') {
        const { entries, text } = await api.collectionEntries(member.target);

        changed = (await api.editCollection(member.target, {
            title: typeof object.title === 'string' ? object.title : '',
            ...(typeof object.subtitle === 'string' ? { subtitle: object.subtitle } : {}),
            ...(typeof object.summary === 'string' ? { summary: object.summary } : {}),
            entries,
            ...(text !== undefined ? { text } : {}),
            relations: stated,
        })).did;
    }
    else {
        const { v: _v, author: _author, grant: _grant, ...rest } = object;

        void _v; void _author; void _grant;
        changed = await api.edit(member.target, { ...rest, relations: stated });
    }

    // Where the service continued it, the continuation is what waits.
    if (changed && changed !== member.target) {
        keepContinued(me.did, member.did, changed);
    }
}

// Marks publications of the reader's part of a collection, and says in one
// message what could not be marked.
async function markAll(api: Api, me: Me, members: Changing[], collection: string, version: string | undefined): Promise<string> {
    if (members.length === 0) {
        return '';
    }
    if (!version) {
        return 'The collection was saved, but its version is not known, so nothing was marked part of it.';
    }

    const failed = await inTurn(members, member => ('problem' in member
        ? Promise.resolve(`${member.name}: ${member.problem}, so it was not marked part of the collection.`)
        : markPartOf(api, me, member, collection, version).then(() => '', failure => message(failure))));

    return failed.filter(Boolean).join(' ');
}

// The editor of a collection: its title, subtitle and summary, its
// relations, and its entries, which are added by a link, a DID or an embed,
// or as headings, and renamed, moved, indented, outdented and removed. A
// member is shown at its latest version or fixed at the version the indexer
// shows when that is chosen. The limits of the document are checked before
// anything is sent.
//
// `editing` is the collection being changed, with its entries as the service
// stores them; without it, a new collection is made. `onDone` is told the
// collection's DID and title once it is saved, and anything that was not done.
function CollectionEditor({ api, me, editing, continuing, onDone }: {
    api: Api; me: Me;
    editing?: { did: string; object: NonNullable<Publication['memeplex']>; entries: CollectionEntry[]; text?: string; contents?: ContentsEntry[] };
    // What the reader is asked before a collection held elsewhere is continued here.
    continuing?: string;
    onDone: (saved?: { did: string; title: string; version?: string }, problem?: string) => void;
}) {
    const keys = useRef(0);
    const keyed = (entries: CollectionEntry[]): Drafted[] => entries.map(entry => ({
        key: keys.current += 1,
        ...(entry.did ? { did: entry.did } : {}),
        ...(entry.version ? { version: entry.version } : {}),
        title: entry.title ?? '',
        entries: keyed(entry.entries ?? []),
    }));
    const object = editing?.object;
    const [title, setTitle] = useState(typeof object?.title === 'string' ? object.title : '');
    const [subtitle, setSubtitle] = useState(typeof object?.subtitle === 'string' ? object.subtitle : '');
    const [summary, setSummary] = useState(typeof object?.summary === 'string' ? object.summary : '');
    const [relations, setRelations] = useState<RelationEntry[]>(() => relationsIn(object));
    const [text, setText] = useState(editing?.text ?? '');
    const [lookingUp, setLookingUp] = useState(false);
    const [list, setList] = useState<Drafted[]>(() => keyed(editing?.entries ?? []));
    // The members' publications where they are known: from the collection's contents, and as each is added.
    // The rest are named through the shared reads, a few at a time, since a collection may list thousands.
    const [known, setKnown] = useState(() => membersIn(editing?.contents));
    const read = useContext(Names);
    const naming = useMemo(() => read && bounded(read, 6), [read]);
    const [written, setWritten] = useState('');
    const [heading, setHeading] = useState('');
    // Lookups under way: of a member being added, or of the version a member is fixed at.
    const [finding, setFinding] = useState(0);
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState('');
    const [asking, setAsking] = useState(false);
    // The members to be marked, while the reader is asked whether to continue those held elsewhere.
    const [marking, setMarking] = useState<Changing[] | undefined>(undefined);
    const here = useRef(true);

    useEffect(() => {
        here.current = true;

        return () => { here.current = false; };
    }, []);

    const full = countOf(list) >= COLLECTION_ENTRIES;
    const change = (path: EntryPath, changed: (siblings: Drafted[], at: number) => Drafted[]) =>
        setList(now => changeUnder(now, path.slice(0, -1), siblings => changed(siblings, path[path.length - 1])));
    const set = (path: EntryPath, fields: Partial<Drafted>) => change(path, (siblings, at) => siblings.map((entry, index) => (index === at ? { ...entry, ...fields } : entry)));
    const remove = (path: EntryPath) => change(path, (siblings, at) => siblings.filter((_, index) => index !== at));
    const move = (path: EntryPath, step: number) => change(path, (siblings, at) => {
        const moved = [...siblings];

        [moved[at], moved[at + step]] = [moved[at + step], moved[at]];

        return moved;
    });
    // Under the entry before it, as the last entry there.
    const indent = (path: EntryPath) => change(path, (siblings, at) => siblings.flatMap((entry, index) => {
        if (index === at) {
            return [];
        }

        return index === at - 1 ? [{ ...entry, entries: [...entry.entries, siblings[at]] }] : [entry];
    }));
    // After the entry it is under, in the list that entry is in.
    const outdent = (path: EntryPath) => setList(now => {
        const parent = path.slice(0, -1);
        const after = parent[parent.length - 1];
        const entry = entryAt(now, path);
        const without = changeUnder(now, parent, siblings => siblings.filter((_, index) => index !== path[path.length - 1]));

        return changeUnder(without, parent.slice(0, -1), siblings => [...siblings.slice(0, after + 1), entry, ...siblings.slice(after + 1)]);
    });

    // Looks up what is written and adds it at the end: at its latest version
    // for a link or a DID, and at the version an embed names.
    const add = async () => {
        setProblem('');

        const named = relationTargetIn(written);

        if (!named) {
            setProblem('That is not a link to a publication, a DID or an embed.');
            return;
        }
        setFinding(count => count + 1);
        try {
            const did = 'versionId' in named ? await api.owner(named.versionId) : named.did;
            const found = did ? await api.publication(did) : undefined;

            if (!here.current) {
                return;
            }
            if (!did || found?.state !== 'published' || !found.memeplex) {
                setProblem('Nothing published could be found there.');
                return;
            }
            // A collection is not a member of itself, through any object of its chain.
            if (editing && [did, found.did, found.head, ...found.chain ?? []].includes(editing.did)) {
                setProblem('A collection cannot list itself.');
                return;
            }

            const own = found.memeplex.author === me.did && RELATING.includes(found.memeplex.kind);
            const stated = editing !== undefined && relationsIn(found.memeplex).some(each => each.relation === 'part-of' && each.target === editing.did);

            setList(now => (countOf(now) >= COLLECTION_ENTRIES ? now : [...now, {
                key: keys.current += 1,
                did,
                ...('versionId' in named ? { version: named.versionId } : {}),
                title: '',
                entries: [],
                added: true,
                ...(own ? { own: true, mark: !stated } : {}),
            }]));
            setKnown(had => new Map(had).set(did, found));
            setWritten('');
        }
        catch (failure) {
            if (here.current) {
                setProblem(message(failure));
            }
        }
        finally {
            if (here.current) {
                setFinding(count => count - 1);
            }
        }
    };

    // Fixes a member at the version the indexer shows, or lets it follow its latest.
    const pin = async (path: EntryPath, entry: Drafted, fixed: boolean) => {
        setProblem('');
        if (!fixed) {
            set(path, { version: undefined });
            return;
        }
        setFinding(count => count + 1);
        try {
            const found = await api.publication(entry.did!);
            const version = found?.state === 'published' ? shownVersion(found) : undefined;

            if (!here.current) {
                return;
            }
            if (!version) {
                setProblem('The version the indexer shows could not be read, so the member follows its latest version.');
                return;
            }
            // Found again by its key, since the entries may have moved meanwhile.
            setList(now => {
                const fix = (entries: Drafted[]): Drafted[] => entries.map(each => (each.key === entry.key
                    ? { ...each, version }
                    : { ...each, entries: fix(each.entries) }));

                return fix(now);
            });
        }
        catch (failure) {
            if (here.current) {
                setProblem(message(failure));
            }
        }
        finally {
            if (here.current) {
                setFinding(count => count - 1);
            }
        }
    };

    // Saves the collection, then marks the members given part of it. `skipped`
    // are members left unmarked because marking them would continue them.
    const write = async (members: Changing[], skipped: Changing[] = []) => {
        setMarking(undefined);
        setBusy(true);
        try {
            const fields: CollectionFields = {
                title: title.trim(),
                ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
                ...(summary.trim() ? { summary: summary.trim() } : {}),
                entries: documentEntries(list),
                ...(text.trim() ? { text } : {}),
                ...relationsField(relations),
            };
            const made = editing ? await api.editCollection(editing.did, fields) : await api.publishCollection(fields);
            // A part-of relation names the object just written and the version of it made.
            const did = made.did ?? editing!.did;
            const failed = [
                await markAll(api, me, members, did, made.version),
                ...skipped.map(each => `${each.name} was not marked part of the collection, since that would continue it here.`),
            ].filter(Boolean).join(' ');

            onDone({ did, title: fields.title, ...(made.version ? { version: made.version } : {}) }, failed || undefined);
        }
        catch (failure) {
            if (here.current) {
                setProblem(message(failure));
                setBusy(false);
            }
        }
    };

    // Checks the collection, and finds how each member to be marked would be
    // changed before anything is written. Where marking one would continue
    // it here, the reader is asked first.
    const save = async () => {
        setAsking(false);

        const refused = !title.trim() ? 'A collection needs a title.' : collectionProblem(documentEntries(list), text.trim() ? text : undefined);

        if (refused) {
            setProblem(refused);
            return;
        }
        setBusy(true);
        setProblem('');

        const marked = [...new Set(everyEntry(list).filter(each => each.mark && each.did).map(each => each.did!))];
        const members = await inTurn(marked, did => changing(api, me, did));

        if (!here.current) {
            return;
        }
        if (members.some(each => 'continues' in each && each.continues)) {
            setMarking(members);
            return;
        }
        await write(members);
    };
    const continuingMembers = (marking ?? []).filter((each): each is Extract<Changing, { target: string }> => 'continues' in each && each.continues);

    // Writes a presentation from the entries, in place of what is written:
    // a heading for each heading, at its depth, and an embed of each member
    // on a line of its own, at the version its entry fixes or else the one
    // the indexer shows.
    const [generating, setGenerating] = useState(false);
    const startFromDefault = async () => {
        setGenerating(true);
        setProblem('');
        try {
            const unknown = [...new Set(everyEntry(list).filter(each => each.did && !each.version && !known.has(each.did)).map(each => each.did!))];
            const found = new Map(known);

            (await inTurn(unknown, did => api.publication(did).catch(() => undefined))).forEach((publication, at) => {
                if (publication) {
                    found.set(unknown[at], publication);
                }
            });

            const lines: string[] = [];
            const missed: string[] = [];
            const write = (entries: Drafted[], depth: number) => {
                for (const entry of entries) {
                    if (entry.did === undefined) {
                        lines.push('', `${'#'.repeat(Math.min(depth + 1, 6))} ${entry.title.trim()}`, '');
                    }
                    else {
                        const publication = found.get(entry.did);
                        const version = entry.version ?? (publication ? shownVersion(publication) : undefined);
                        const words = (entry.title.trim() || nameOf(entry.did, publication)).replace(/[[\]\\\n]/g, ' ').trim();

                        if (version) {
                            lines.push(`- ![${words}](${entry.did}?versionId=${version})`);
                        }
                        else {
                            missed.push(words);
                        }
                    }
                    write(entry.entries, depth + 1);
                }
            };

            write(list, 1);
            if (here.current) {
                setText(`${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`);
                if (missed.length > 0) {
                    setProblem(`The version of ${missed.join(', ')} could not be read, so ${missed.length === 1 ? 'it was' : 'they were'} left out of the presentation.`);
                }
            }
        }
        finally {
            if (here.current) {
                setGenerating(false);
            }
        }
    };
    // What the presentation and the entries disagree on: members it does not
    // embed, and what it embeds that is not a member. Neither stops a save.
    const presentationWarnings = useMemo(() => {
        if (!text.trim()) {
            return [];
        }

        const members = everyEntry(list).filter(each => each.did).map(each => each.did!);
        const memberSet = new Set(members);
        // A short embed names a version only: the members' known versions say whose it is.
        const byVersion = new Map<string, string>();

        for (const entry of everyEntry(list)) {
            const publication = entry.did ? known.get(entry.did) : undefined;
            const version = entry.version ?? (publication ? shownVersion(publication) : undefined);

            if (entry.did && version) {
                byVersion.set(version, entry.did);
            }
        }

        const embedded = new Set<string>();
        const strangers: string[] = [];

        for (const [, address] of text.matchAll(/!\[[^\]]*\]\(\s*([^)\s]+)\s*\)/g)) {
            const embed = embedOf(address);

            if (!embed) {
                continue;
            }

            const did = embed.did ?? byVersion.get(embed.version);

            if (did && memberSet.has(did)) {
                embedded.add(did);
            }
            else if (embed.did) {
                strangers.push(short(embed.did));
            }
        }

        const left = [...new Set(members.filter(did => !embedded.has(did)))];
        const theseMembers = left.length === 1 ? 'this member' : `these ${left.length} members`;
        const notMembers = strangers.length === 1 ? 'something that is not a member' : `${strangers.length} things that are not members`;

        return [
            ...(left.length > 0 ? [`The presentation does not show ${theseMembers}: ${left.map(did => nameOf(did, known.get(did))).join(', ')}.`] : []),
            ...(strangers.length > 0 ? [`The presentation embeds ${notMembers}: ${[...new Set(strangers)].join(', ')}.`] : []),
        ];
    }, [text, list, known]);

    const rows = (entries: Drafted[], parent: EntryPath): ReactNode => (
        <ol>
            {entries.map((entry, index) => {
                const path = [...parent, index];
                const where = path.map(at => at + 1).join('.');
                const depth = path.length;

                return (
                    <li key={entry.key} className="entry">
                        {entry.did === undefined
                            ? (
                                <label className="inline">
                                    Heading {where}{' '}
                                    <input value={entry.title} disabled={busy} maxLength={ENTRY_TITLE} onChange={event => set(path, { title: event.target.value })} />
                                </label>
                            )
                            : (
                                <>
                                    <span className="mono" title={entry.did}>{known.has(entry.did) ? <MathLine text={nameOf(entry.did, known.get(entry.did))} /> : <EntryName did={entry.did} />}</span>{' '}
                                    <label className="inline">
                                        Title {where}{' '}
                                        <input value={entry.title} disabled={busy} maxLength={ENTRY_TITLE} placeholder="Its own title" onChange={event => set(path, { title: event.target.value })} />
                                    </label>{' '}
                                    <select
                                        aria-label={`Version of ${where}`}
                                        value={entry.version ? 'fixed' : 'latest'}
                                        disabled={busy || finding > 0}
                                        onChange={event => pin(path, entry, event.target.value === 'fixed')}
                                    >
                                        <option value="latest">Latest version</option>
                                        <option value="fixed">This version</option>
                                    </select>
                                </>
                            )}{' '}
                        <button type="button" className="quiet" disabled={busy || index === 0} aria-label={`Move ${where} up`} onClick={() => move(path, -1)}>Up</button>
                        <button type="button" className="quiet" disabled={busy || index === entries.length - 1} aria-label={`Move ${where} down`} onClick={() => move(path, 1)}>Down</button>
                        <button type="button" className="quiet" disabled={busy || index === 0 || depth + depthOf(entry) > COLLECTION_DEPTH} aria-label={`Indent ${where}`} onClick={() => indent(path)}>Indent</button>
                        <button type="button" className="quiet" disabled={busy || depth === 1} aria-label={`Outdent ${where}`} onClick={() => outdent(path)}>Outdent</button>
                        <button type="button" className="quiet" disabled={busy} aria-label={`Remove ${where}`} onClick={() => remove(path)}>Remove</button>
                        {entry.own && (
                            <label className="inline">
                                <input type="checkbox" checked={Boolean(entry.mark)} disabled={busy} onChange={event => set(path, { mark: event.target.checked })} />
                                Also mark it as part of this collection
                            </label>
                        )}
                        {entry.added && !entry.own && (
                            <p className="muted note">It shows as published in this collection only once its author marks it part of the collection.</p>
                        )}
                        {entry.entries.length > 0 && rows(entry.entries, path)}
                    </li>
                );
            })}
        </ol>
    );

    return (
        <section className="composer collection-editor" aria-label={editing ? 'Edit collection' : 'New collection'}>
            <label>
                Title
                <input value={title} disabled={busy} maxLength={300} onChange={event => setTitle(event.target.value)} />
            </label>
            <label>
                Subtitle
                <input value={subtitle} disabled={busy} maxLength={300} onChange={event => setSubtitle(event.target.value)} />
            </label>
            <label>
                Summary
                <textarea value={summary} disabled={busy} maxLength={5000} rows={2} onChange={event => setSummary(event.target.value)} />
            </label>
            <fieldset className="entries">
                <legend>Contents</legend>
                {list.length === 0 ? <p className="muted">Nothing is listed yet.</p> : <Names.Provider value={naming}>{rows(list, [])}</Names.Provider>}
                <p className="adding">
                    <label className="inline">
                        Member
                        <input value={written} disabled={busy || full} placeholder="A link, a DID or an embed" onChange={event => setWritten(event.target.value)} />
                    </label>{' '}
                    <button type="button" className="quiet" disabled={busy || full || !written.trim()} onClick={add}>Add</button>
                </p>
                <p className="adding">
                    <label className="inline">
                        Heading
                        <input value={heading} disabled={busy || full} maxLength={ENTRY_TITLE} onChange={event => setHeading(event.target.value)} />
                    </label>{' '}
                    <button
                        type="button"
                        className="quiet"
                        disabled={busy || full || !heading.trim()}
                        onClick={() => {
                            setList(now => [...now, { key: keys.current += 1, title: heading.trim(), entries: [] }]);
                            setHeading('');
                        }}
                    >
                        Add heading
                    </button>
                </p>
                {full && <p className="muted">A collection lists {COLLECTION_ENTRIES} entries at most.</p>}
            </fieldset>
            <fieldset className="presentation-field">
                <legend>Presentation</legend>
                <p className="muted note">Optional. Markdown shown in place of the list of contents, with each embedded member on a line of its own. The contents above still decide what the collection holds and the order Previous and Next follow.</p>
                <textarea aria-label="Presentation" value={text} disabled={busy} rows={8} onChange={event => setText(event.target.value)} />
                <button type="button" className="quiet" disabled={busy || generating || list.length === 0} onClick={startFromDefault}>Start from the default view</button>
                {presentationWarnings.map(warning => <p key={warning} className="muted warning">{warning}</p>)}
            </fieldset>
            <RelationsField api={api} value={relations} onChange={setRelations} onAdding={setLookingUp} disabled={busy} />
            {problem && <p role="alert" className="error">{problem}</p>}
            {asking && continuing && <Ask label="Continue this collection here" onContinue={save} onCancel={() => setAsking(false)}>{continuing}</Ask>}
            {marking && continuingMembers.length > 0 && (
                <Ask
                    label="Mark publications held elsewhere"
                    onContinue={() => write(marking)}
                    onCancel={() => write(marking.filter(each => !('continues' in each && each.continues)), continuingMembers)}
                >
                    {continuingThese(
                        continuingMembers.map(each => ({ name: each.name, grant: each.last.memeplex.grant })),
                        `Marking ${continuingMembers.length === 1 ? 'it' : 'them'} part of this collection`,
                    )}
                    {' '}Cancel saves the collection and leaves {continuingMembers.length === 1 ? 'it' : 'them'} unmarked.
                </Ask>
            )}
            <button disabled={busy || finding > 0 || lookingUp || !title.trim()} onClick={() => (continuing ? setAsking(true) : save())}>{editing ? 'Save' : 'Publish'}</button>{' '}
            <button className="quiet" disabled={busy} onClick={() => onDone()}>Cancel</button>
        </section>
    );
}

// The editor of one of the reader's collections, once the service has given
// the entries it stores for it. What could not be marked part of the
// collection after a save is said before the editor closes.
function CollectionEdit({ api, me, publication, continuing, onDone }: {
    api: Api; me: Me; publication: Publication; continuing?: string; onDone: (saved?: boolean, changed?: string) => void;
}) {
    const [stored, setStored] = useState<{ entries: CollectionEntry[]; text?: string } | undefined>(undefined);
    const [problem, setProblem] = useState('');
    const [after, setAfter] = useState<{ changed?: string; problem: string } | undefined>(undefined);

    useEffect(() => {
        let current = true;

        api.collectionEntries(publication.did!).then(
            read => { if (current) setStored({ entries: read.entries, ...(typeof read.text === 'string' ? { text: read.text } : {}) }); },
            failure => { if (current) setProblem(message(failure)); },
        );

        return () => { current = false; };
    }, [api, publication.did]);

    if (after) {
        return (
            <div className="composer">
                <p role="alert" className="error">{after.problem}</p>
                <button className="quiet" onClick={() => onDone(true, after.changed)}>Close</button>
            </div>
        );
    }
    if (problem) {
        return (
            <div className="composer">
                <p role="alert" className="error">{problem}</p>
                <button className="quiet" onClick={() => onDone()}>Cancel</button>
            </div>
        );
    }
    if (stored === undefined) {
        return <p className="muted">Reading the contents…</p>;
    }

    return (
        <CollectionEditor
            api={api}
            me={me}
            editing={{ did: publication.did!, object: publication.memeplex!, entries: stored.entries, ...(stored.text !== undefined ? { text: stored.text } : {}), contents: publication.contents }}
            continuing={continuing}
            onDone={(saved, failed) => {
                if (saved && failed) {
                    setAfter({ changed: saved.did, problem: failed });
                    return;
                }
                onDone(Boolean(saved), saved?.did);
            }}
        />
    );
}

// A member in the editor, by its title as the indexer shows it, or its short DID.
function EntryName({ did }: { did: string }) {
    const now = useNow(did);

    return <MathLine text={nameOf(did, now ?? undefined)} />;
}

// Adds a publication of the reader's to one of their collections, at the
// end, and has it state that it is part of the collection, in one step.
function AddToCollection({ api, me, publication, onClose }: { api: Api; me: Me; publication: Publication; onClose: () => void }) {
    const [collections, setCollections] = useState<Publication[] | null>(null);
    const [chosen, setChosen] = useState('');
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState('');
    const [problem, setProblem] = useState('');
    // What the add would write, while the reader is asked whether to continue what it would continue.
    const [planned, setPlanned] = useState<Adding | undefined>(undefined);

    useEffect(() => {
        let current = true;

        // Every page of them: a user may have more collections than one page holds.
        const every = async () => {
            const all: Publication[] = [];

            for (;;) {
                const page = await api.collectionsBy(me.did, all.length);

                all.push(...page.publications);
                if (page.publications.length === 0 || all.length >= page.total) {
                    return all;
                }
            }
        };

        every().then(
            all => {
                if (current) {
                    // A collection is not offered to be added to itself.
                    const own = new Set([publication.did, publication.head, ...publication.chain ?? []]);
                    const others = all.filter(each => each.did && !own.has(each.did) && !(each.chain ?? []).some(one => own.has(one)));

                    setCollections(others);
                    setChosen(others[0]?.did ?? '');
                }
            },
            failure => { if (current) setProblem(message(failure)); },
        );

        return () => { current = false; };
    }, [api, me.did, publication.did, publication.head, publication.chain]);

    // Writes what was planned: the collection with the entry added, then the publication marked part of it.
    const write = async (plan: Adding) => {
        setPlanned(undefined);
        setBusy(true);
        try {
            const object = plan.collection.memeplex;
            const made = await api.editCollection(plan.at, {
                title: typeof object.title === 'string' ? object.title : '',
                ...(typeof object.subtitle === 'string' ? { subtitle: object.subtitle } : {}),
                ...(typeof object.summary === 'string' ? { summary: object.summary } : {}),
                entries: plan.entries,
                ...(plan.text !== undefined ? { text: plan.text } : {}),
                ...relationsField(relationsIn(object)),
            });

            // Where the service continued the collection, the continuation is what waits.
            if (made.did && made.did !== plan.at) {
                keepContinued(me.did, chosen, made.did);
            }

            const failed = await markAll(api, me, [plan.member], made.did ?? plan.at, made.version);

            if (failed) {
                setProblem(failed);
            }
            else {
                setSaid(`Added to ${plan.title}, and marked part of it. Both wait to be anchored.`);
            }
        }
        catch (failure) {
            setProblem(message(failure));
        }
        finally {
            setBusy(false);
        }
    };

    // Reads the collection and the publication as a change to each finds it,
    // and writes nothing until both can be changed. Where either would be
    // continued here, the reader is asked first.
    const add = async () => {
        setBusy(true);
        setProblem('');
        setSaid('');
        try {
            const { did: at, entries, text } = await api.collectionEntries(chosen);
            // The collection's fields as the node has them, which an edit that waits may have changed.
            const last = await api.unanchored(at);

            if (last?.memeplex.kind !== 'collection') {
                throw new Error('The collection could not be read.');
            }

            const member = await changing(api, me, publication.did!);

            if ('problem' in member) {
                throw new Error(`This publication cannot be marked part of the collection: ${member.problem}. Nothing was added.`);
            }

            const listed = entries.some(function within(entry): boolean {
                return entry.did === publication.did || (entry.entries ?? []).some(within);
            });
            const added = listed ? entries : [...entries, { did: publication.did! }];
            const refused = collectionProblem(added, text);

            if (refused) {
                throw new Error(refused);
            }

            const plan: Adding = {
                at, entries: added, ...(text !== undefined ? { text } : {}), collection: last, member, title: calledAt(chosen, last.memeplex),
                continuing: [
                    ...(grantsOf(me).has(String(last.memeplex.grant)) ? [] : [{ name: calledAt(chosen, last.memeplex), grant: last.memeplex.grant }]),
                    ...(member.continues ? [{ name: member.name, grant: member.last.memeplex.grant }] : []),
                ],
            };

            if (plan.continuing.length > 0) {
                setPlanned(plan);
                setBusy(false);
                return;
            }
            await write(plan);
        }
        catch (failure) {
            setProblem(message(failure));
            setBusy(false);
        }
    };

    return (
        <section className="card" aria-label="Add to collection">
            {collections === null && !problem && <p className="muted">Loading your collections…</p>}
            {collections?.length === 0 && <p className="muted">You have no published collections. Make one on the Collections tab of your page.</p>}
            {collections && collections.length > 0 && (
                <p>
                    <label className="inline">
                        Collection{' '}
                        <select value={chosen} disabled={busy} onChange={event => setChosen(event.target.value)}>
                            {collections.map(each => <option key={each.did} value={each.did}>{nameOf(each.did!, each)}</option>)}
                        </select>
                    </label>{' '}
                    <button disabled={busy || !chosen || Boolean(said)} onClick={add}>Add</button>
                </p>
            )}
            {said && <p role="status">{said}</p>}
            {problem && <p role="alert" className="error">{problem}</p>}
            {planned && (
                <Ask label="Continue here" onContinue={() => write(planned)} onCancel={() => setPlanned(undefined)}>
                    {continuingThese(planned.continuing, 'Adding this publication to the collection')} Cancel changes nothing.
                </Ask>
            )}
            <button className="quiet" disabled={busy} onClick={onClose}>Close</button>
        </section>
    );
}

// The largest file the service stores, for a paper or to embed.
const FILE_BYTES = 10_000_000;

// What a paper says of one of its files, where it is one that can be asked
// for: the paper is a stranger's, and so is what it says.
const fileOf = (value: unknown): FileRef | undefined => {
    const file = value as { cid?: unknown; type?: unknown; bytes?: unknown } | undefined;

    return file && typeof file.cid === 'string' && /^[A-Za-z0-9]{1,128}$/.test(file.cid) && typeof file.type === 'string' && typeof file.bytes === 'number'
        ? { cid: file.cid, type: file.type, bytes: file.bytes }
        : undefined;
};

// A paper's downloads: its PDF, and its source. A browser saves them, under
// the paper's name. The PDF can also be shown in the page (`ViewPdf`).
function Downloads({ object, api }: { object: NonNullable<Publication['memeplex']>; api: Api }) {
    const pdf = fileOf(object.pdf);
    const source = fileOf(object.source);
    const viewable = pdf && api.view(pdf);
    const name = (object.title ?? 'paper').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'paper';

    if (!pdf && !source) {
        return null;
    }

    return (
        <div className="downloads">
            {pdf && <a href={api.download(pdf, `${name}.pdf`)} download={`${name}.pdf`}>PDF ({sized(pdf.bytes)})</a>}
            {viewable && <> <ViewPdf address={viewable} name={`${name}.pdf`} /></>}
            {pdf && source && ' · '}
            {source && (
                <a
                    href={api.download(source, `${name}${source.type === 'application/gzip' ? '.tar.gz' : '.tex'}`)}
                    download={`${name}${source.type === 'application/gzip' ? '.tar.gz' : '.tex'}`}
                >
                    Source ({sized(source.bytes)})
                </a>
            )}
        </div>
    );
}

// A file chosen for a paper, which the service stores when it is chosen. It
// is the paper's once it is published with it.
function FileField({ label, kind, accept, value, onChange, store, disabled, onStoring }: {
    label: string; kind: 'pdf' | 'source'; accept: string; value: (FileRef & { name: string }) | null;
    onChange: (file: (FileRef & { name: string }) | null) => void;
    store: (kind: 'pdf' | 'source', file: Blob) => Promise<FileRef>; disabled: boolean; onStoring: (storing: boolean) => void;
}) {
    const [storing, setStoring] = useState(false);
    const [problem, setProblem] = useState('');
    const here = useRef(true);

    useEffect(() => {
        here.current = true;

        return () => { here.current = false; };
    }, []);

    const choose = async (file: File) => {
        setProblem('');
        if (file.size > FILE_BYTES) {
            setProblem(`${label} may be 10 MB at most.`);
            return;
        }
        setStoring(true);
        onStoring(true);
        try {
            const stored = await store(kind, file);

            if (here.current) {
                onChange({ ...stored, name: file.name });
            }
        }
        catch (failure) {
            if (here.current) {
                setProblem(`${label} was not stored: ${message(failure)}`);
            }
        }
        finally {
            if (here.current) {
                setStoring(false);
                onStoring(false);
            }
        }
    };

    return (
        <div className="file">
            {value
                ? (
                    <p>
                        {label}: {value.name} ({sized(value.bytes)}){' '}
                        <button className="quiet" disabled={disabled} onClick={() => onChange(null)}>Remove</button>
                    </p>
                )
                : (
                    <label>
                        {label}
                        <input
                            type="file"
                            accept={accept}
                            disabled={disabled || storing}
                            onChange={event => {
                                const [file] = event.target.files ?? [];

                                event.target.value = '';
                                if (file) {
                                    choose(file);
                                }
                            }}
                        />
                    </label>
                )}
            {storing && <p className="muted">Storing {label}…</p>}
            {problem && <p role="alert" className="error">{problem}</p>}
        </div>
    );
}

// Who wrote a paper. Its publisher lists them, which is the publisher's claim:
// each of the others is shown as having confirmed it, of this revision or of
// an earlier one, or as listed by the publisher. Where the paper is open, how
// each stands is read from the indexer, and a reader it lists can confirm it.
const LISTED = 5;

function Authors({ publication, api, reader, past = false }: { publication: Publication; api?: Api; reader?: Me; past?: boolean }) {
    const object = publication.memeplex!;
    const authors = Array.isArray(object.authors) ? (object.authors as unknown[]).filter((each): each is string => typeof each === 'string') : [];
    const others = authors.filter(each => each !== object.author);
    const revision = shownVersion(publication);
    const [stands, setStands] = useState<Coauthor[] | null>(null);
    // Read anew whenever what the paper is shown in is: a confirmation is
    // anchored, or taken back, without the paper changing.
    const reads = useContext(Reads);
    const [confirming, setConfirming] = useState(false);
    const [error, setError] = useState('');
    // The reader's confirmation of this revision, where it waits to be anchored.
    const pending = useContext(Pendings);
    const confirmation = pending.all.find(each => each.target === publication.did && each.tag === 'coauthor' && each.version === revision && !each.withdrawn);
    // A confirmation of it they took back, which the indexer may show until the withdrawal is anchored.
    const withdrawn = pending.all.some(each => each.target === publication.did && each.tag === 'coauthor' && each.version === revision && each.withdrawn);

    useEffect(() => {
        if (!api || past || !publication.did || others.length === 0) {
            return undefined;
        }

        let stale = false;

        api.coauthors(publication.did).then(read => { if (!stale) setStands(read); }, () => undefined);

        return () => { stale = true; };
        // How each stands is of the revision shown.
    }, [api, past, publication.did, revision, others.length, reads]);

    const shown = (did: string) => stands?.find(each => each.did === did)?.status;
    const listed = Boolean(reader && others.includes(reader.did));
    // The reader is shown as having confirmed this revision from when they do.
    const waits = listed && (shown(reader!.did) !== 'confirmed' || withdrawn) && (confirming || confirmation !== undefined);
    const standing = (did: string): Coauthor['status'] | undefined => {
        if (did !== reader?.did || !listed) {
            return shown(did);
        }

        return waits ? 'confirmed' : withdrawn && shown(did) === 'confirmed' ? 'listed' : shown(did);
    };
    const mine = listed ? standing(reader!.did) : undefined;

    // Once the indexer shows the reader's confirmation it waits no more, and
    // one they take back after that is theirs to make once more.
    const anchored = listed && shown(reader!.did) === 'confirmed' && !withdrawn;

    useEffect(() => {
        if (anchored && confirmation) {
            pending.change(now => now.filter(each => each.did !== confirmation.did || each.withdrawn));
        }
    }, [anchored, confirmation, pending]);
    const confirm = async () => {
        setConfirming(true);
        setError('');
        try {
            const did = await api!.publish({ kind: 'tag', target: publication.did, targetVersion: revision, tag: 'coauthor' });

            pending.change(now => [...now, { target: publication.did!, did, version: revision!, what: 'Your confirmation', tag: 'coauthor' }]);
        }
        catch (failure) {
            setError(message(failure));
        }
        finally {
            setConfirming(false);
        }
    };

    return (
        <div className="authors">
            <ul>
                <li><Identity did={object.author} /></li>
                {(api ? others : others.slice(0, LISTED - 1)).map(did => (
                    <li key={did}>
                        <Identity did={did} />
                        {api && stands && (
                            <span className="muted" title={waits && did === reader?.did ? WAITS : undefined}>
                                {' '}
                                {standing(did) === 'confirmed'
                                    ? 'confirmed'
                                    : standing(did) === 'confirmed-other' ? 'confirmed an earlier revision' : 'listed by the publisher'}
                            </span>
                        )}
                    </li>
                ))}
            </ul>
            {!api && others.length > LISTED - 1 && <p className="muted">and {others.length - (LISTED - 1)} more</p>}
            {/* A reader the paper lists says so themselves, of the revision they have read. */}
            {api && reader && stands && mine !== undefined && mine !== 'confirmed' && may(reader, 'memeplex:tag') && revision && (
                <p>
                    {mine === 'confirmed-other' ? 'You confirmed an earlier revision of this paper. ' : 'This paper lists you as a coauthor. '}
                    <button className="quiet" disabled={confirming} onClick={confirm}>Confirm this revision</button>
                </p>
            )}
            {error && <p role="alert" className="error">{error}</p>}
        </div>
    );
}

// A summary: plain text with its math rendered, or exactly as written where
// the source is asked for.
function Summary({ text, source = false }: { text: string; source?: boolean }) {
    return source ? <p className="text summary">{text}</p> : <MathText className="text summary" text={text} />;
}

// What an entry shows above its text, as it was written: its title, and the
// subtitle a writer may give under it. A summary is a paper's, and is shown
// under them where there is one. Each is plain text with its math rendered.
function Heading({ title, subtitle = '', summary = '' }: { title: string; subtitle?: string; summary?: string }) {
    return (
        <>
            {title.trim() && <h3><MathLine text={title.trim()} /></h3>}
            {subtitle.trim() && <MathText className="subtitle" text={subtitle.trim()} />}
            {summary.trim() && <MathText className="text summary" text={summary.trim()} />}
        </>
    );
}

// Whether a text is an address the protocol takes for where a work first
// appeared: an `https` one, with no space in it, of no more code points than
// the protocol counts.
const ORIGINAL_LENGTH = 2000;
const isOriginal = (text: string) => {
    if (!/^https:\/\/\S+$/.test(text) || [...text].length > ORIGINAL_LENGTH) {
        return false;
    }

    // The protocol goes by the shape alone. The pages make a link, and ask for one, only of what a browser can open.
    try {
        return new URL(text).protocol === 'https:';
    }
    catch {
        return false;
    }
};

// A date as the protocol writes it, in words. It is a day and no instant, so
// it is read in no time zone but its own, and in the calendar it is written in
// whatever the reader's is: another calendar's year is another number.
const dayOf = (date: string): string | undefined => {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);

    if (!parts) {
        return undefined;
    }

    // The year is set as it is written: given to a Date at its making, one below 100 is read as one in the 1900s.
    const [year, month, of] = parts.slice(1).map(Number);
    const day = new Date(0);

    day.setUTCFullYear(year, month - 1, of);

    // A day that is none comes out as another, and is not shown as that one.
    return day.getUTCFullYear() === year && day.getUTCMonth() === month - 1 && day.getUTCDate() === of
        ? day.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC', calendar: 'gregory' })
        : undefined;
};

// When and where a work first appeared, as its author says: a claim, shown
// apart from the time the version was anchored. The address is a stranger's,
// followed as a link in text is and only where it is an `https` one.
function First({ object }: { object: NonNullable<Publication['memeplex']> }) {
    const day = typeof object.firstPublished === 'string' ? dayOf(object.firstPublished) : undefined;
    const original = typeof object.original === 'string' && isOriginal(object.original) ? object.original : undefined;

    if (!day && !original) {
        return null;
    }

    return (
        <p className="first muted">
            {day ? `First published ${day}` : 'First published elsewhere'}
            {original && <>{' · '}<a href={original} target="_blank" rel="noreferrer noopener" aria-label="original publication">original</a></>}
        </p>
    );
}

// The places to say when and where a work first appeared, for one that is
// brought here from somewhere else. Both may be left empty.
function FirstFields({ date, original, disabled, onDate, onOriginal }: {
    date: string; original: string; disabled: boolean; onDate: (date: string) => void; onOriginal: (original: string) => void;
}) {
    return (
        <fieldset className="first-fields">
            <legend>If it was first published elsewhere</legend>
            <label>
                First published
                <input type="date" value={date} disabled={disabled} onChange={event => onDate(event.target.value)} />
            </label>
            <label>
                Original
                <input type="url" value={original} disabled={disabled} placeholder="https://" onChange={event => onOriginal(event.target.value)} />
            </label>
            {original.trim() && !isOriginal(original.trim()) && <p className="muted" role="status">The original is an https address, with no spaces.</p>}
        </fieldset>
    );
}

// The title and subtitle of an object that has them, and where it first appeared.
function Titled({ object }: { object: NonNullable<Publication['memeplex']> }) {
    return (
        <>
            <Heading title={object.title ?? ''} subtitle={typeof object.subtitle === 'string' ? object.subtitle : ''} />
            <First object={object} />
        </>
    );
}

// A text the reader writes, which is Markdown, with a view of how it will be
// shown. The view is made by what shows a published entry, so it is what
// readers will see. `before` is what an entry shows above its text: an
// article's title and summary, under which its body is set apart. `published` is the text as it will be published,
// where that is not the text as it is typed: a post is published trimmed, and
// white space before a line changes what Markdown makes of it.
//
// The two views are tabs: one of them is in the order the Tab key follows, and
// the arrow keys move between them. A panel is named for the text it is of, as
// a page can hold more than one of these.
function Draft({ label, value, onChange, disabled, rows, before, published = value, onStoring }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    // Told while an image or a file is being stored for this text: what is
    // written is not whole until its embed is in it, so it is not yet to be published.
    onStoring?: (storing: boolean) => void;
    disabled?: boolean;
    rows: number;
    before?: ReactNode;
    published?: string;
}) {
    const [showing, setShowing] = useState<'write' | 'preview'>('write');
    const id = useId();
    const tabs = useRef<Partial<Record<'write' | 'preview', HTMLButtonElement | null>>>({});
    const upload = useContext(Uploads);
    const area = useRef<HTMLTextAreaElement | null>(null);
    const chooser = useRef<HTMLInputElement | null>(null);
    const fileChooser = useRef<HTMLInputElement | null>(null);
    // Where the reader was writing, kept apart from the text box: the box is
    // gone while the preview is shown, and comes back without its place.
    const caret = useRef<number | undefined>(undefined);
    // Called when the text box comes and when it goes, and at no other time:
    // the box as it comes back is given the place the reader left.
    const placed = useCallback((element: HTMLTextAreaElement | null) => {
        if (element && caret.current !== undefined) {
            element.setSelectionRange(caret.current, caret.current);
        }
        area.current = element;
    }, []);
    // What is being stored for the text, if anything.
    const [storing, setStoring] = useState<'image' | 'file' | false>(false);
    const [problem, setProblem] = useState('');
    // The text as it is when an image or a file has been stored, which may be later than when it was chosen.
    const latest = useRef(value);

    latest.current = value;

    // A text that has been put away takes no image that was still being stored for it.
    const here = useRef(true);

    useEffect(() => {
        here.current = true;

        return () => { here.current = false; };
    }, []);
    useEffect(() => { onStoring?.(storing !== false); }, [onStoring, storing]);

    // Puts an embed where the reader is writing once what it embeds has been
    // stored, in the text as it then is: they may have gone on writing meanwhile.
    const insert = (words: string, versionId: string) => {
        const text = latest.current;
        const place = Math.min(area.current?.selectionStart ?? caret.current ?? text.length, text.length);
        const before = text.slice(0, place);
        const after = text.slice(place);

        onChange([
            before,
            before.trim() && !/\n\s*$/.test(before) ? '\n\n' : '',
            `![${words}](v:${versionId})`,
            after.trim() && !/^\s*\n/.test(after) ? '\n\n' : '',
            after,
        ].join(''));
    };
    // The words of an embed made from a name, with nothing in them that would end the embed.
    const wordsFrom = (name: string, otherwise: string) => name.replace(/[[\]\\\n]/g, ' ').trim() || otherwise;

    // Has the service store what is given and puts its embed where the reader
    // was writing, or says why it was not stored.
    const storeAs = async (what: 'image' | 'file', store: () => Promise<{ versionId: string; words: string }>) => {
        setStoring(what);
        try {
            const { versionId, words } = await store();

            if (here.current) {
                insert(words, versionId);
            }
        }
        catch (failure) {
            if (here.current) {
                setProblem(`The ${what} was not stored: ${message(failure)}`);
            }
        }
        finally {
            if (here.current) {
                setStoring(false);
            }
        }
    };

    // Has the service store the image chosen as an image asset. The words of
    // the embed are the file's name, for the reader to change to what the
    // image shows.
    const addImage = async (image: File) => {
        setProblem('');
        if (!IMAGE_KINDS.includes(image.type)) {
            setProblem('An image is PNG, JPEG, WebP or GIF.');
            return;
        }
        if (image.size > IMAGE_BYTES) {
            setProblem('An image may be 10 MB at most.');
            return;
        }

        await storeAs('image', async () => ({ versionId: (await upload!.image(image)).versionId, words: wordsFrom(image.name.replace(/\.[^.]*$/, ''), 'image') }));
    };

    // Has the service store the file chosen as a file asset, under its name
    // and type, which a reader is offered it as a download by. The words of
    // the embed are its name as the service stored it.
    const addFile = async (file: File) => {
        setProblem('');
        if (file.size > FILE_BYTES) {
            setProblem('A file may be 10 MB at most.');
            return;
        }

        await storeAs('file', async () => {
            const stored = await upload!.file(file, file.name || 'file', file.type);

            return { versionId: stored.versionId, words: wordsFrom(stored.filename, 'file') };
        });
    };

    // A file given by a paste or a drop: an image text may embed is embedded
    // as an image, and any other file as a file.
    const addGiven = (file: File) => (IMAGE_KINDS.includes(file.type) ? addImage(file) : addFile(file));

    const tab = (view: 'write' | 'preview', name: string) => (
        <button
            role="tab"
            className="quiet"
            id={`${id}-${view}-tab`}
            aria-selected={showing === view}
            aria-controls={`${id}-${view}`}
            tabIndex={showing === view ? 0 : -1}
            ref={element => { tabs.current[view] = element; }}
            onClick={() => setShowing(view)}
            onKeyDown={event => {
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    const other = view === 'write' ? 'preview' : 'write';

                    event.preventDefault();
                    setShowing(other);
                    tabs.current[other]?.focus();
                }
            }}
        >
            {name}
        </button>
    );

    return (
        <div className="draft">
            <div role="tablist" aria-label={`${label}: write or preview`}>
                {tab('write', 'Write')}
                {tab('preview', 'Preview')}
            </div>
            {showing === 'write' ? (
                <div role="tabpanel" id={`${id}-write`} aria-label={`${label}: write`}>
                    <label>
                        {label}
                        <textarea
                            ref={placed}
                            value={value}
                            disabled={disabled}
                            rows={rows}
                            onSelect={event => { caret.current = event.currentTarget.selectionStart; }}
                            onChange={event => {
                                caret.current = event.target.selectionStart;
                                onChange(event.target.value);
                            }}
                            onDragOver={event => {
                                // A file may be dropped here, where the browser would otherwise open it.
                                if (upload && !storing && event.dataTransfer.types.includes('Files')) {
                                    event.preventDefault();
                                }
                            }}
                            onDrop={event => {
                                const [given] = event.dataTransfer.files;

                                if (!upload || !given) {
                                    return;
                                }
                                event.preventDefault();
                                if (!storing) {
                                    addGiven(given);
                                }
                            }}
                            onPaste={event => {
                                if (!upload || storing) {
                                    return;
                                }
                                // What was copied as text is pasted as text. A spreadsheet or a
                                // document puts a picture of what was copied on the clipboard
                                // beside its words, and that picture is not what the reader meant.
                                if ([...event.clipboardData.items].some(item => item.kind === 'string' && item.type === 'text/plain')) {
                                    return;
                                }
                                // The first file on the clipboard, which is an image copied from
                                // a page or another app, a screenshot, or a file copied from
                                // a file manager. Pasting more than one at a time is left to
                                // the Add image and Add file buttons, one at a time.
                                for (const item of event.clipboardData.items) {
                                    if (item.kind === 'file') {
                                        const given = item.getAsFile();

                                        if (given) {
                                            event.preventDefault();
                                            addGiven(given);
                                            return;
                                        }
                                    }
                                }
                            }}
                        />
                    </label>
                    {upload && (
                        <p className="adding">
                            <input
                                ref={chooser}
                                type="file"
                                hidden
                                accept={IMAGE_KINDS.join(',')}
                                aria-label={`An image to add to ${label}`}
                                onChange={event => {
                                    const [image] = event.target.files ?? [];

                                    // The same image may be chosen once more.
                                    event.target.value = '';
                                    if (image) {
                                        addImage(image);
                                    }
                                }}
                            />
                            <input
                                ref={fileChooser}
                                type="file"
                                hidden
                                aria-label={`A file to add to ${label}`}
                                onChange={event => {
                                    const [file] = event.target.files ?? [];

                                    event.target.value = '';
                                    if (file) {
                                        addFile(file);
                                    }
                                }}
                            />
                            <button type="button" className="quiet" disabled={disabled || storing !== false} onClick={() => chooser.current?.click()}>
                                {storing === 'image' ? 'Storing the image…' : 'Add image'}
                            </button>
                            {' '}
                            <button type="button" className="quiet" disabled={disabled || storing !== false} onClick={() => fileChooser.current?.click()}>
                                {storing === 'file' ? 'Storing the file…' : 'Add file'}
                            </button>
                            {problem && <span role="alert" className="error"> {problem}</span>}
                        </p>
                    )}
                </div>
            ) : (
                <div role="tabpanel" id={`${id}-preview`} aria-label={`${label} preview`} className="post preview">
                    {before}
                    {published.trim()
                        ? <Markdown text={published} className={before ? 'text article' : 'text'} />
                        : <p className="muted">Nothing to preview.</p>}
                </div>
            )}
        </div>
    );
}

// A reply that gives a verdict is a review. The verdict is a few words of the
// reviewer's own, which a venue words as it likes, and is asked for where what
// is answered is something reviewed.
const VERDICT = 300;

// A text field of a draft, or empty.
const stringIn = (value: unknown) => (typeof value === 'string' ? value : '');

// The relations a draft kept, where it kept any.
const relationsKept = (fields: Record<string, unknown> | undefined): RelationEntry[] | undefined =>
    (Array.isArray(fields?.relations) ? fields.relations as RelationEntry[] : undefined);

// What a draft begun as a relation to a publication is, as the timeline offers it.
const RELATED_DRAFTS: Record<string, string> = {
    'translation-of': 'translation',
    corrects: 'correction',
    retracts: 'retraction',
    uses: 'publication that uses another',
    'part-of': 'part of a collection',
};

// The drafts begun as a relation to a publication: the timeline composer each
// is of, and the relation and target it was begun with, read from its key,
// since the user may have changed the relations it states since.
function relatedDrafts(store: DraftStore): { key: string; kind: 'post' | 'article' | 'paper'; origin: DraftOrigin; relations: RelationEntry[] }[] {
    return store.keys().flatMap(key => {
        const found = /^(post|article|paper):([a-z-]+):(did:.+)$/.exec(key);

        if (!found) {
            return [];
        }

        const [, kind, relation, target] = found;

        return [{ key, kind: kind as 'post' | 'article' | 'paper', origin: { relation: relation as Relation, target }, relations: relationsKept(store.draftOf(key)?.fields) ?? [] }];
    });
}

// The passage a reply's draft quotes, where it kept a well-formed one.
function quotingIn(fields: Record<string, unknown> | undefined): { passage: Passage; version: string; review: boolean; n: number } | null {
    const kept = fields?.quoting as { passage?: Partial<Passage>; version?: unknown; review?: unknown } | undefined;
    const passage = kept?.passage;

    return passage && Number.isInteger(passage.start) && Number.isInteger(passage.end) && typeof passage.exact === 'string' && typeof kept.version === 'string'
        ? { passage: { start: passage.start!, end: passage.end!, exact: passage.exact }, version: kept.version, review: kept.review === true, n: 0 }
        : null;
}

// The relation and target a composer on the timeline was opened with, from a
// publication's menu.
interface DraftOrigin {
    relation: Relation;
    target: string;
}

// The key of a draft written from the timeline: `post`, `article` or `paper`,
// or for one begun as a relation to a publication, that relation and its
// target, whatever relations it states now.
const timelineDraft = (kind: 'post' | 'article' | 'paper', origin: DraftOrigin | undefined) =>
    (origin ? `${kind}:${origin.relation}:${origin.target}` : kind);

// Whether a composer's draft is stored in this browser, and why storing it
// failed. Where another tab changed the draft too, the user chooses which
// text to keep.
function DraftState({ status, onResolve, busy = false }: {
    status?: DraftStatus; onResolve: (choice: 'theirs' | 'mine') => void;
    // Whether the choice waits, as while what is written is being published.
    busy?: boolean;
}) {
    if (!status) {
        return null;
    }
    if (status.other) {
        return (
            <p role="alert" className="note">
                This draft was also changed in another tab.{' '}
                <button className="quiet" disabled={busy} onClick={() => onResolve('theirs')}>Use the other text</button>{' '}
                <button className="quiet" disabled={busy} onClick={() => onResolve('mine')}>Keep this text</button>
            </p>
        );
    }
    if (status.error) {
        return <p className="muted draft-state">Draft not saved: {status.error}. It is lost if this page closes.</p>;
    }

    return status.saved ? <p className="muted draft-state">Draft saved in this browser.</p> : null;
}

function Verdict({ verdict }: { verdict: string }) {
    return <p className="verdict"><span className="badge">Review</span> {verdict}</p>;
}

function Composer({ label, onPublish, onCancel, reviewing = false, relating, quoting, draftKey, context, onTaken, action = 'Publish', optional = false, held = false }: {
    label: string; onPublish: (text: string, verdict?: string, relations?: RelationEntry[]) => Promise<void>;
    // What the button that publishes says, and whether it may publish no text.
    action?: string;
    optional?: boolean;
    // Whether publishing waits for something else in progress, such as another response.
    held?: boolean;
    // The key what is written is kept under as a draft (`drafts.ts`), and
    // what the draft keeps with it that the composer does not hold, such as
    // the passage a reply quotes.
    draftKey?: string;
    context?: Record<string, unknown>;
    // Given the fields of another tab's draft the user chose, so that what the
    // draft keeps beside the composer's own, such as the passage, is shown too.
    onTaken?: (fields: Record<string, unknown>) => void;
    // The passage of the target that what is written is about, with the way to
    // make it about the whole target again.
    quoting?: { exact: string; onRemove: () => void };
    // Puts away what was begun, where there is something to put away.
    onCancel?: () => void;
    // Whether a verdict may be given with what is written.
    reviewing?: boolean;
    // Where what is written may state relations, and those it starts with.
    relating?: { api: Api; initial: RelationEntry[] };
}) {
    // Whether an image is being stored for what is written.
    const [storing, setStoring] = useState(false);
    const draft = useDraft(draftKey);
    const kept = draft.initial?.fields;
    const [text, setText] = useState(stringIn(kept?.text));
    const [relations, setRelations] = useState<RelationEntry[]>(() => relationsKept(kept) ?? relating?.initial ?? []);
    // Whether a relation being added is still being looked up, which what is published waits for.
    const [lookingUp, setLookingUp] = useState(false);
    const [verdict, setVerdict] = useState(stringIn(kept?.verdict));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const blank = !text.trim() && !verdict.trim();

    const contextKept = JSON.stringify(context ?? {});

    useEffect(() => {
        draft.keep({ text, verdict, relations, ...context }, blank);
        // `draft` and `context` are made again on each render; what is kept is what changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [text, verdict, relations, blank, contextKept]);
    // Puts away what was written, and what it was written with.
    const discardDraft = () => {
        draft.discard();
        setText('');
        setVerdict('');
        setRelations(relating?.initial ?? []);
        quoting?.onRemove();
    };
    // Ends a choice between this tab's text and another tab's, and shows the
    // text kept.
    const resolveDraft = (choice: 'theirs' | 'mine') => {
        const now = draft.resolve(choice);

        if (now) {
            setText(stringIn(now.fields.text));
            setVerdict(stringIn(now.fields.verdict));
            setRelations(relationsKept(now.fields) ?? relating?.initial ?? []);
            onTaken?.(now.fields);
        }
    };

    const publish = async () => {
        setBusy(true);
        setError('');
        try {
            await onPublish(text.trim(), reviewing && verdict.trim() ? verdict.trim() : undefined, ...(relating ? [relations] : []));
            draft.discard();
            setText('');
            setVerdict('');
            setRelations([]);
        }
        catch (failure) {
            setError(message(failure));
        }
        finally {
            setBusy(false);
        }
    };

    return (
        <div className="composer">
            {quoting && (
                <div className="passage-quoting">
                    <Quote exact={quoting.exact} />
                    <button className="quiet" disabled={busy} onClick={quoting.onRemove}>Remove</button>
                </div>
            )}
            {reviewing && (
                <label>
                    Verdict
                    <input
                        value={verdict}
                        disabled={busy}
                        maxLength={VERDICT}
                        placeholder="For a review: accept, minor revisions… Leave it empty for a reply."
                        onChange={event => setVerdict(event.target.value)}
                    />
                </label>
            )}
            <Draft
                label={label}
                value={text}
                onChange={setText}
                disabled={busy}
                rows={3}
                published={text.trim()}
                before={reviewing && verdict.trim() ? <Verdict verdict={verdict.trim()} /> : undefined}
                onStoring={setStoring}
            />
            {relating && <RelationsField api={relating.api} value={relations} onChange={setRelations} onAdding={setLookingUp} disabled={busy} />}
            {error && <p role="alert" className="error">{error}</p>}
            <button disabled={busy || held || storing || lookingUp || (!optional && !text.trim())} onClick={publish}>{reviewing && verdict.trim() ? 'Publish review' : action}</button>
            {onCancel && <>{' '}<button className="quiet" disabled={busy} onClick={onCancel}>Cancel</button></>}
            {draftKey && !blank && <>{' '}<button className="quiet" disabled={busy || storing} onClick={discardDraft}>Discard draft</button></>}
            <DraftState status={draft.status} onResolve={resolveDraft} busy={busy} />
        </div>
    );
}

// An article: a post with a title, whose body the service stores apart from
// the entry. A timeline shows its title, and the subtitle where it has one.
// The DIDs written in a list of coauthors, one to a line or with commas
// between, and whatever in it is no DID.
export function coauthorsIn(written: string): { dids: string[]; others: string[] } {
    const parts = written.split(/[\s,]+/).filter(Boolean);
    const dids = [...new Set(parts.filter(part => /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/.test(part)))];

    return { dids, others: parts.filter(part => !dids.includes(part)) };
}

// The most authors a paper lists, its publisher among them.
const AUTHORS = 100;

// An article, or a paper: a paper has an abstract, and lists who wrote it with
// its publisher. Listing someone is the publisher's claim, which each of them
// confirms for themselves.
function ArticleComposer({ onPublish, onCancel, paper = false, store, relating, draftKey }: {
    onPublish: (article: {
        title: string; subtitle?: string; body: string; summary?: string; coauthors?: string[]; pdf?: FileRef; source?: FileRef;
        firstPublished?: string; original?: string; relations?: RelationEntry[];
    }) => Promise<void>;
    onCancel: () => void;
    paper?: boolean;
    // How a paper's files are stored, where the reader may have them stored.
    store?: (kind: 'pdf' | 'source', file: Blob) => Promise<FileRef>;
    // Where what is written may state relations, and those it starts with.
    relating?: { api: Api; initial: RelationEntry[] };
    // The key what is written is kept under as a draft (`drafts.ts`).
    draftKey?: string;
}) {
    const draft = useDraft(draftKey);
    const kept = draft.initial?.fields;
    const [relations, setRelations] = useState<RelationEntry[]>(() => relationsKept(kept) ?? relating?.initial ?? []);
    // Whether a relation being added is still being looked up, which what is published waits for.
    const [lookingUp, setLookingUp] = useState(false);
    const [pdf, setPdf] = useState<(FileRef & { name: string }) | null>(null);
    const [source, setSource] = useState<(FileRef & { name: string }) | null>(null);
    // How many of the paper's files are being stored.
    const [filing, setFiling] = useState(0);
    const reference = (file: (FileRef & { name: string }) | null) => (file ? { cid: file.cid, type: file.type, bytes: file.bytes } : undefined);
    const [title, setTitle] = useState(stringIn(kept?.title));
    const [subtitle, setSubtitle] = useState(stringIn(kept?.subtitle));
    const [summary, setSummary] = useState(stringIn(kept?.summary));
    const [listed, setListed] = useState(stringIn(kept?.coauthors));
    const [first, setFirst] = useState(stringIn(kept?.firstPublished));
    const [original, setOriginal] = useState(stringIn(kept?.original));
    const [body, setBody] = useState(stringIn(kept?.body));
    const others = coauthorsIn(listed);
    const [busy, setBusy] = useState(false);
    // Whether an image is being stored for what is written.
    const [storing, setStoring] = useState(false);
    const [error, setError] = useState('');
    // A paper's files are not kept in a draft, since the service publishes
    // only files it stored within the hour.
    const blank = ![title, subtitle, summary, listed, first, original, body].some(each => each.trim());

    useEffect(() => {
        draft.keep({ title, subtitle, summary, coauthors: listed, firstPublished: first, original, body, relations }, blank);
        // `draft` is made again on each render; what it keeps is what changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [title, subtitle, summary, listed, first, original, body, relations, blank]);
    // Ends a choice between this tab's text and another tab's, and shows the
    // text kept.
    const resolveDraft = (choice: 'theirs' | 'mine') => {
        const fields = draft.resolve(choice)?.fields;

        if (choice === 'theirs') {
            setTitle(stringIn(fields?.title));
            setSubtitle(stringIn(fields?.subtitle));
            setSummary(stringIn(fields?.summary));
            setListed(stringIn(fields?.coauthors));
            setFirst(stringIn(fields?.firstPublished));
            setOriginal(stringIn(fields?.original));
            setBody(stringIn(fields?.body));
            setRelations(relationsKept(fields) ?? relating?.initial ?? []);
        }
    };

    const publish = async () => {
        setBusy(true);
        setError('');
        try {
            await onPublish({
                title: title.trim(),
                ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
                body,
                ...(paper ? { summary: summary.trim(), coauthors: others.dids } : {}),
                ...(paper && pdf ? { pdf: reference(pdf) } : {}),
                ...(paper && source ? { source: reference(source) } : {}),
                ...(first ? { firstPublished: first } : {}),
                ...(original.trim() ? { original: original.trim() } : {}),
                ...(relating ? { relations } : {}),
            });
            draft.discard();
        }
        catch (failure) {
            setError(message(failure));
            setBusy(false);
        }
    };

    return (
        <div className="composer">
            {paper && kept && <p className="muted note">This is your draft. Add the PDF and source again, if it has them: a draft keeps no files.</p>}
            <label>
                Title
                <input value={title} disabled={busy} onChange={event => setTitle(event.target.value)} />
            </label>
            <label>
                Subtitle
                <input value={subtitle} disabled={busy} maxLength={300} onChange={event => setSubtitle(event.target.value)} />
            </label>
            {paper && (
                <>
                    <label>
                        Abstract
                        <textarea value={summary} disabled={busy} rows={4} maxLength={5000} onChange={event => setSummary(event.target.value)} />
                    </label>
                    <label>
                        Coauthors
                        <textarea
                            value={listed}
                            disabled={busy}
                            rows={2}
                            placeholder="Their DIDs, one to a line. You are the first author."
                            onChange={event => setListed(event.target.value)}
                        />
                    </label>
                    {others.others.length > 0 && <p role="alert" className="error">Not a DID: {others.others.join(', ')}</p>}
                    {others.dids.length >= AUTHORS && <p role="alert" className="error">A paper lists {AUTHORS} authors at most.</p>}
                    {others.dids.length > 0 && (
                        <p className="muted">Each is listed by you until they confirm it, which they do from the paper.</p>
                    )}
                    {/* A paper may carry its typeset PDF and its source, which readers download. */}
                    {store && (
                        <>
                            <FileField
                                label="PDF"
                                kind="pdf"
                                accept="application/pdf,.pdf"
                                value={pdf}
                                onChange={setPdf}
                                store={store}
                                disabled={busy}
                                onStoring={storing => setFiling(count => count + (storing ? 1 : -1))}
                            />
                            <FileField
                                label="Source"
                                kind="source"
                                accept=".tex,.gz,.tgz,application/x-tex,application/gzip"
                                value={source}
                                onChange={setSource}
                                store={store}
                                disabled={busy}
                                onStoring={storing => setFiling(count => count + (storing ? 1 : -1))}
                            />
                        </>
                    )}
                </>
            )}
            <Draft
                label={paper ? 'Paper' : 'Article'}
                value={body}
                onChange={setBody}
                disabled={busy}
                rows={14}
                before={<Heading title={title} subtitle={subtitle} summary={paper ? summary : ''} />}
                onStoring={setStoring}
            />
            <FirstFields date={first} original={original} disabled={busy} onDate={setFirst} onOriginal={setOriginal} />
            {relating && <RelationsField api={relating.api} value={relations} onChange={setRelations} onAdding={setLookingUp} disabled={busy} />}
            {error && <p role="alert" className="error">{error}</p>}
            <button
                disabled={busy || storing || lookingUp || filing > 0 || !title.trim() || !body.trim() || Boolean(original.trim() && !isOriginal(original.trim()))
                    || (paper && (!summary.trim() || others.others.length > 0 || others.dids.length >= AUTHORS))}
                onClick={publish}
            >
                {paper ? 'Publish paper' : 'Publish article'}
            </button>{' '}
            {/* Cancel puts the composer away and keeps the draft, which opens again with it. */}
            <button className="quiet" disabled={busy} onClick={onCancel}>Cancel</button>
            {draftKey && !blank && <>{' '}<button className="quiet" disabled={busy} onClick={() => { draft.discard(); onCancel(); }}>Discard draft</button></>}
            <DraftState status={draft.status} onResolve={resolveDraft} busy={busy} />
        </div>
    );
}

// Something the user has published that its chain has not anchored yet. It is
// not a publication until then, and the indexer does not show it.
interface Waiting {
    did: string;
    // A post's or a reply's text, which is Markdown.
    text?: string;
    // The verdict a review gives.
    verdict?: string;
    // Whether it is a paper, which is listed apart from an article.
    paper?: boolean;
    // Whether it is a collection, which is listed with the author's collections.
    collection?: boolean;
    // An article's title and subtitle, which are shown as they were written.
    title?: string;
    subtitle?: string;
    target?: string;
    // The version of the target a reply is made on, and the passage of it
    // that the reply is about.
    version?: string;
    passage?: Passage;
    // The chain it waits to be anchored on, once the service has said.
    registry?: string;
    // Whether the service says it will never be published.
    failed?: boolean;
}

// A passage as this browser kept it, where it has a passage's shape.
const passageOf = (kept: unknown): Passage | undefined => {
    const { start, end, exact } = (kept && typeof kept === 'object' ? kept : {}) as Record<string, unknown>;

    return Number.isSafeInteger(start) && Number.isSafeInteger(end) && typeof exact === 'string'
        ? { start: start as number, end: end as number, exact }
        : undefined;
};

// What the reader has published and the indexer has not shown is kept in this
// browser, for each reader, so that it is still there when the page is read
// anew. It is put away when the indexer shows it, or the service says it is
// published, and it is the reader's to put away when it never will be.
const WAITING = 'memepool.waiting.';

function readWaiting(reader: string): Waiting[] {
    try {
        const stored = JSON.parse(localStorage.getItem(WAITING + reader) ?? '[]');

        return Array.isArray(stored)
            ? stored.filter(each => each && typeof each === 'object' && typeof each.did === 'string').map(each => ({
                did: each.did,
                ...(typeof each.text === 'string' ? { text: each.text } : {}),
                ...(typeof each.verdict === 'string' ? { verdict: each.verdict } : {}),
                ...(each.paper === true ? { paper: true } : {}),
                ...(each.collection === true ? { collection: true } : {}),
                ...(typeof each.title === 'string' ? { title: each.title } : {}),
                ...(typeof each.subtitle === 'string' ? { subtitle: each.subtitle } : {}),
                ...(typeof each.target === 'string' ? { target: each.target } : {}),
                ...(typeof each.version === 'string' ? { version: each.version } : {}),
                ...(passageOf(each.passage) ? { passage: passageOf(each.passage) } : {}),
                ...(typeof each.registry === 'string' ? { registry: each.registry } : {}),
                ...(each.failed === true ? { failed: true } : {}),
            }))
            : [];
    }
    catch {
        return [];
    }
}

// What the reader published that the indexer does not show yet, as the post it
// will be: who wrote it and what it says. That it waits, and where, is said by
// the tooltip on its header, where a post's time is. One that will never be
// published says so.
//
// `quote` is the passage of its target that a reply is about, where it was
// checked against the target's text.
function Awaited({ entry, author, onDismiss, quote }: { entry: Waiting; author: string; onDismiss: (did: string) => void; quote?: { exact: string; onShow?: () => void } }) {
    return (
        <article className={entry.failed ? 'post failed' : 'post'}>
            <header title={entry.failed ? undefined : [WAITS, ...(entry.registry ? ['on', entry.registry] : [])].join(' ')}>
                <Identity did={author} />
                {entry.failed && <span className="badge" role="status">Not published</span>}
            </header>
            {entry.title !== undefined && <Heading title={entry.title} subtitle={entry.subtitle} />}
            {entry.verdict !== undefined && <Verdict verdict={entry.verdict} />}
            {quote && <Quote exact={quote.exact} onShow={quote.onShow} />}
            {entry.text !== undefined && <Markdown text={entry.text} />}
            {entry.failed && (
                <footer>
                    <span className="muted">This was not anchored under a grant in force, and will not be published.</span>{' '}
                    <button className="quiet" onClick={() => onDismiss(entry.did)}>Dismiss</button>
                </footer>
            )}
        </article>
    );
}

// A word as a tag is published: lower case, composed, with the spaces inside
// it made hyphens, so that one tag does not splinter across spellings.
export function tagWord(written: string): string {
    // Composed after lower-casing, which can take a composed letter apart.
    return written.trim().toLowerCase().normalize('NFC').replace(/\s+/g, '-');
}

const LIKE = '❤️';

// The icons of the actions under a publication, drawn in the text's colour.
// A filled icon shows the reader's own response.
const ICONS = {
    reply: ['M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z'],
    boost: ['M17 2l4 4-4 4', 'M3 11V9a3 3 0 0 1 3-3h15', 'M7 22l-4-4 4-4', 'M21 13v2a3 3 0 0 1-3 3H3'],
    like: ['M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z'],
    save: ['M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z'],
    zap: ['M13 2L3 14h9l-1 8 10-12h-9l1-8z'],
    link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
};

function Icon({ name, filled = false }: { name: keyof typeof ICONS; filled?: boolean }) {
    return (
        <svg className="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill={filled ? 'currentColor' : 'none'}>
            {ICONS[name].map(path => <path key={path} d={path} />)}
        </svg>
    );
}

// One action under a publication: its icon, its count where it is above 0,
// and a tooltip that says what it does. Its accessible name is `label`, with
// the count, which the icon does not say. The tooltip is the `title` for a
// pointer, and the same words shown on keyboard focus, which a browser does
// not do for a `title`.
function Action({ icon, label, tip, count, pressed, filled, disabled, onClick }: {
    icon: keyof typeof ICONS; label: string; tip: string; count?: number; pressed?: boolean; filled?: boolean; disabled?: boolean; onClick: () => void;
}) {
    // Escape dismisses the tooltip shown on focus, until the focus leaves.
    const [dismissed, setDismissed] = useState(false);

    return (
        <button
            className={['quiet', 'action', ...(pressed ? ['mine'] : []), ...(dismissed ? ['dismissed'] : [])].join(' ')}
            aria-label={label}
            aria-pressed={pressed === undefined ? undefined : pressed ? 'true' : 'false'}
            title={tip}
            disabled={disabled}
            onClick={onClick}
            onKeyDown={event => { if (event.key === 'Escape') { setDismissed(true); } }}
            onBlur={() => setDismissed(false)}
        >
            <Icon name={icon} filled={filled ?? pressed} />
            {count ? <span className="count">{count}</span> : null}
            <span className="tip" aria-hidden="true">{tip}</span>
        </button>
    );
}

// A count with its icon, for a reader who cannot take the action: the words
// are there for a screen reader, and as the tooltip.
function Counted({ icon, count, words }: { icon: keyof typeof ICONS; count: number; words: string }) {
    return (
        <span className="action" title={words}>
            <Icon name={icon} />
            {count ? <span className="count" aria-hidden="true">{count}</span> : null}
            <span className="visually-hidden">{words}</span>
        </span>
    );
}

// The reactions a reader puts on an object, each a tag of its own: how it is
// offered, what the reader is told of it, and how it is taken back.
const REACTIONS = [
    { tag: '👍', offer: 'Thumb up', what: 'Your thumb up', undo: 'Undo thumb up' },
    { tag: '👎', offer: 'Thumb down', what: 'Your thumb down', undo: 'Undo thumb down' },
    { tag: LIKE, offer: 'Like', what: 'Your like', undo: 'Unlike' },
];

// What the row of actions under a listed publication acts with: the reader,
// the grants of theirs this service publishes under, the way to read, and how
// a publication is opened to reply to it. A list outside the reader's pages has none.
const Rows = createContext<{ api: Api; me: Me; grants: Set<string>; reply: (publication: Publication) => void } | undefined>(undefined);

// The row of actions under a listed publication.
// `unboost` is how a boost card of the reader's own undoes itself: its row's
// Boost is pressed, and undoes that boost.
function Row({ publication, unboost }: { publication: Publication; unboost?: () => void }) {
    const rows = useContext(Rows);

    if (!rows || !publication.did || publication.state === 'withdrawn' || !publication.memeplex) {
        return null;
    }

    return <Respond listed api={rows.api} me={rows.me} grants={rows.grants} target={publication} onReply={() => rows.reply(publication)} onUnboost={unboost} />;
}

// Whether the reader's grant lets the service publish with an action. What it
// does not allow is not offered: it would be refused, or published and never
// attributed.
const may = (me: Me, action: string) => me.grant !== undefined && (!me.actions || me.actions.includes(action));

// What others have made of an object, and the reader's own responses to it: a
// boost, a thumb up or down, a like, a tag. Each is an object of the reader's,
// and counts once its chain has anchored it.
// The objects the reader has withdrawn in this session, which the indexer
// shows until their withdrawal is anchored. It is kept above any one post, so
// that leaving a post and coming back offers no undoing of what is undone.
//
// `settle` is told of a withdrawal the indexer has been seen to show, which is
// put away from what is kept and stays withdrawn for as long as the page is
// open: what was read before then may still show the object published.
const Withdrawn = createContext<{ dids: ReadonlySet<string>; add: (did: string) => void; settle: (dids: string[]) => void }>(
    { dids: new Set(), add: () => undefined, settle: () => undefined },
);

// A response of the reader's that its chain has not anchored yet: an object
// they made of another, a boost or a tag, or one of theirs they took
// back. It is shown as done from when it is made, and kept in this browser, for
// each reader, so that it is still shown so when the page is read anew.
//
// What they made is put away once the indexer shows it, or when the service
// says it will never be published, and the reader is told. What they took back
// is put away once the indexer shows it withdrawn, or the service says it never
// will be published: until then the indexer may show it, its creation having
// been anchored before its withdrawal.
interface Pending {
    // What it was made of.
    target: string;
    // The object made, or taken back.
    did: string;
    // Whether it is taken back.
    withdrawn?: true;
    // The version of the target it is of.
    version?: string;
    // What the reader is told of it, where it is not published.
    what?: string;
    // A post that names the target, a boost, and its comment where it has
    // one, which makes it a quote post.
    boost?: true;
    text?: string;
    tag?: string;
    // The passage of the target a tag is put on.
    passage?: Passage;
    // Where it is taken back by continuing it: the continuation the service
    // made and withdrew, which is what is asked about.
    via?: string;
}

const PENDING = 'memepool.responding.';

// What stands for the DID of a response while the service has yet to give it.
const UNMADE = 'unmade';

function pendingIn(stored: string | null): Pending[] {
    try {
        const read = JSON.parse(stored ?? '[]');

        // A rating this browser kept is dropped: the pages make and show none.
        return Array.isArray(read)
            ? read.filter(each => each && typeof each === 'object' && typeof each.target === 'string' && typeof each.did === 'string'
                && each.rating === undefined).map(each => ({
                target: each.target,
                did: each.did,
                ...(each.withdrawn === true ? { withdrawn: true as const } : {}),
                ...(typeof each.version === 'string' ? { version: each.version } : {}),
                ...(typeof each.what === 'string' ? { what: each.what } : {}),
                ...(each.boost === true ? { boost: true as const } : {}),
                ...(each.boost === true && typeof each.text === 'string' ? { text: each.text } : {}),
                ...(typeof each.tag === 'string' ? { tag: each.tag } : {}),
                ...(passageOf(each.passage) ? { passage: passageOf(each.passage) } : {}),
                ...(typeof each.via === 'string' ? { via: each.via } : {}),
            }))
            : [];
    }
    catch {
        return [];
    }
}

// The posts, articles, papers and replies the reader has withdrawn, by DID,
// which the indexer shows until the withdrawal is anchored. They are kept in
// this browser, for each reader, until the indexer shows each withdrawn, or
// the service says it never will be published, or the withdrawal is anchored
// and not attributed, when the reader is told.
const WITHDRAWN = 'memepool.withdrawn.';

function withdrawnIn(stored: string | null): string[] {
    try {
        const read = JSON.parse(stored ?? '[]');

        return Array.isArray(read) ? read.filter((each): each is string => typeof each === 'string') : [];
    }
    catch {
        return [];
    }
}

// The continuations the service made of the reader's publications that another
// site, or the reader's own key, held, by the publication's first DID. A
// continuation waits until the indexer shows it as the publication's head, and
// what the node has of it is what an edit that waits says. One the service
// says will never count is put away, and the reader told.
const CONTINUED = 'memepool.continued.';

function readContinued(reader: string): Record<string, string> {
    try {
        const read = JSON.parse(localStorage.getItem(CONTINUED + reader) ?? '{}');

        return read && typeof read === 'object' && !Array.isArray(read)
            ? Object.fromEntries(Object.entries(read).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
            : {};
    }
    catch {
        return {};
    }
}

// Keeps the continuation made of a publication, or, with none, puts it away.
function keepContinued(reader: string, did: string, continuation?: string): void {
    try {
        const { [did]: _had, ...others } = readContinued(reader);

        void _had;
        localStorage.setItem(CONTINUED + reader, JSON.stringify(continuation ? { ...others, [did]: continuation } : others));
    }
    catch {
        // A browser that keeps nothing shows the edit as waiting until the page is read anew.
    }
}

// The node's last version of a publication of the reader's: that of the
// continuation the service made of it where one waits, or else that of the
// publication's head, which is where it is changed.
const lastOf = (api: Api, reader: string, publication: Publication) =>
    api.unanchored(readContinued(reader)[publication.did!] ?? publication.head ?? publication.did!).catch(() => undefined);

function readWithdrawn(reader: string): string[] {
    try {
        return withdrawnIn(localStorage.getItem(WITHDRAWN + reader));
    }
    catch {
        return [];
    }
}

function readPending(reader: string): Pending[] {
    try {
        return pendingIn(localStorage.getItem(PENDING + reader));
    }
    catch {
        return [];
    }
}

// A boost or quote post of the reader's that waits, as the publication it will
// be. What waits of one is kept among the reader's responses and nowhere else:
// its post and the reader's own lists both show it from there.
const boostIn = (each: Pending, me: Me): Publication => ({
    state: 'published',
    did: each.did,
    versions: [],
    memeplex: { kind: 'post', author: me.did, grant: me.grant, target: each.target, targetVersion: each.version, ...(each.text !== undefined ? { text: each.text } : {}) },
});

// What waits of the reader's responses, and how it is changed: each change is
// made to what this browser keeps, which another page of the reader's may have
// added to, and what is then kept is what is shown.
const Pendings = createContext<{ all: Pending[]; change: (change: (all: Pending[]) => Pending[]) => void }>({ all: [], change: () => undefined });

// What the indexer shows of an object's responses, with what the reader has
// done that it does not show yet: what is shown is what it will show once that
// is anchored.
function withPending(read: Responses, pending: Pending[], me: Me): Responses {
    let { boosts, tags } = read;
    const untag = (did: string) => {
        tags = tags.flatMap(each => {
            if (!each.applied?.some(made => made.did === did)) {
                return [each];
            }

            const applied = each.applied.filter(made => made.did !== did);
            const authors = applied.some(made => made.author === me.did) ? each.authors : each.authors.filter(author => author !== me.did);

            return authors.length > 0 ? [{ ...each, authors, applied }] : [];
        });
    };

    for (const each of pending) {
        if (each.withdrawn) {
            boosts = boosts.filter(boost => boost.did !== each.did);
            untag(each.did);
            continue;
        }

        if (each.boost && !boosts.some(boost => boost.did === each.did)) {
            boosts = [...boosts, boostIn(each, me)];
        }
        if (each.tag !== undefined) {
            const tag = each.tag;
            const applying = {
                did: each.did, author: me.did, grant: me.grant ?? '', ...(each.version ? { version: each.version } : {}), ...(each.passage ? { passage: each.passage } : {}),
            };
            const had = tags.find(group => group.tag === tag);

            if (!had) {
                tags = [...tags, { tag, authors: [me.did], applied: [applying] }];
            }
            else if (!had.applied?.some(applied => applied.did === each.did)) {
                tags = tags.map(group => (group === had
                    ? { ...group, authors: group.authors.includes(me.did) ? group.authors : [...group.authors, me.did], applied: [...group.applied ?? [], applying] }
                    : group));
            }
        }
    }

    return { boosts, tags };
}

// Whether the indexer shows what the reader made. A view of the tags that names
// no objects shows the reader's tag where it names them among its authors.
const shownIn = (read: Responses, each: Pending, me: string) => {
    if (each.boost) {
        return read.boosts.some(boost => boost.did === each.did);
    }

    const group = read.tags.find(tag => tag.tag === each.tag);

    return Boolean(group && (group.applied ? group.applied.some(made => made.did === each.did) : group.authors.includes(me)));
};

// What was made of an object at one of its versions: the boosts and tags that
// name that version, of all that name the object. A response is of the version
// it was made on, whatever the object has become since.
export function responsesAt(all: Responses, version: string): Responses {
    return {
        boosts: all.boosts.filter(each => each.memeplex?.targetVersion === version),
        // A view of the tags that does not say which version each was put on tells nothing of one version.
        tags: all.tags.flatMap(each => {
            const applied = each.applied?.filter(made => made.version === version) ?? [];

            return applied.length ? [{ tag: each.tag, authors: [...new Set(applied.map(made => made.author))].sort(), applied }] : [];
        }),
    };
}

// The responses with only the tags on the whole version: a tag on a passage is
// about that passage, and is shown and removed at its mark. A view of the tags
// that names no objects cannot tell, and is taken as it is.
const wholeVersion = (responses: Responses): Responses => ({
    ...responses,
    tags: responses.tags.flatMap(each => {
        if (!each.applied) {
            return [each];
        }

        // An author is left out whose every object listed is on a passage. One
        // the view lists no object of is kept, as a view naming no objects is.
        const applied = each.applied.filter(made => made.passage === undefined);
        const authors = each.authors.filter(author => applied.some(made => made.author === author) || !each.applied!.some(made => made.author === author));

        return authors.length > 0 ? [{ ...each, authors, applied }] : [];
    }),
});

// How the reader's tags on a passage, which are shown at their marks, are
// taken back: which of them can be (the same objects that a badge would take
// back), whether a response is being made or taken back now, and the way to
// take some back.
interface Untag {
    removable: ReadonlySet<string>;
    busy: boolean;
    // Whether they were taken back, and not left to the reader to confirm.
    remove: (dids: string[], what: string, tag: string) => Promise<boolean>;
}

function Respond({ api, me, grants, target, version, past = false, onBoosts, onRelated, onTags, tagging, onTagged, onUntag, listed = false, onReply, onUnboost }: {
    api: Api; me: Me; grants: Set<string>; target: Publication;
    // Undoes the reader's boost that a listed boost card shows, in place of the row's own undoing.
    onUnboost?: () => void;
    // Whether it is the row of actions under a listed publication: Reply,
    // Boost, Like, Save and Copy link, with their counts, read together with
    // those of the rest of the list.
    listed?: boolean;
    // Opens the publication to reply to it, from the row.
    onReply?: () => void;
    // Told the tags on the object, with the reader's that wait, each time they change.
    onTags?: (tags: Responses['tags']) => void;
    // A passage of the version it was selected in that the reader is tagging,
    // and how they are done with it.
    tagging?: { passage: Passage; version: string };
    // Told which passage was tagged, or given up on.
    onTagged?: (done: { passage: Passage; version: string }) => void;
    // Told how to take back the reader's tags on a passage, each time that changes.
    onUntag?: (untag: Untag) => void;
    // Opens the list of boosts, of the version whose responses alone are counted where there is one.
    onBoosts?: (version?: string) => void;
    // Opens the list of the publications that state a relation to the object.
    onRelated?: () => void;
    // A version whose responses alone are counted, where the reader asks for
    // one version's and not all that were made of the object.
    version?: string;
    // Whether an earlier version is looked at: nothing more is made of it from here.
    past?: boolean;
}) {
    const [read, setResponses] = useState<Responses | null>(null);
    // How many publications, by anyone, state a relation to the object, read
    // with the responses. Undefined where that could not be read.
    const [related, setRelated] = useState<number | undefined>(undefined);
    const pending = useContext(Pendings);
    const { change } = pending;
    const { settle } = useContext(Withdrawn);
    // The responses being made or taken back, while the request for them is
    // out: they are shown as done, and the service has yet to say they are.
    const [trying, setTrying] = useState<Pending[]>([]);
    const here = pending.all.filter(each => each.target === target.did);
    // Pins are shown on the author's page, and are no badges.
    const all = read && withoutPins(withPending(read, [...here, ...trying], me));
    // The tags on the whole version, which are the badges here.
    const whole = all && wholeVersion(all);
    // What is counted and shown, which may be one version's. What the reader
    // has made of the object is looked for among all of it: a tag of an
    // earlier version is still theirs to take back.
    const responses = whole && version ? responsesAt(whole, version) : whole;
    const [word, setWord] = useState('');
    // The word of a tag put on a passage.
    const [passageWord, setPassageWord] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // The tags as last told, so that they are told again only when they change.
    const toldTags = JSON.stringify(all?.tags ?? null);

    useEffect(() => {
        if (all && onTags) {
            onTags(all.tags);
        }
        // `all` is made anew at each render; what it says is in `toldTags`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toldTags, onTags]);
    // What the reader made that the service says will never be published.
    const [unpublished, setUnpublished] = useState<string[]>([]);
    const reads = useRef(0);
    const [loads, setLoads] = useState(0);
    // A list's row is read again with the list.
    const listReads = useContext(Reads);
    const listRead = listed ? listReads : 0;
    const saving = useContext(Saves);
    // What Save and Copy link in the row have to say of how they went.
    const [rowSaid, setRowSaid] = useState('');
    // Whether Save in the row waits for the service.
    const [savingNow, setSavingNow] = useState(false);
    // The reader's responses whose move arrived after the responses were last
    // read: what was read names the holder before the move, so they are not
    // offered to take back until they are read again.
    const [stale, setStale] = useState<ReadonlySet<string>>(new Set());
    const staleNow = useRef(stale);

    staleNow.current = stale;
    // What waits, as it is at each render, for an answer to a request made before it.
    const waiting = useRef(here);
    const revision = target.versions[target.current ?? 0]?.opid;
    // Whether an entry is the reader's confirmation of the revision of the paper shown, which Authors puts away.
    const confirming = useCallback((each: Pending) => each.tag === 'coauthor' && target.memeplex?.kind === 'paper' && each.version === revision,
        [target.memeplex?.kind, revision]);

    waiting.current = here;

    const load = useCallback(async () => {
        const mine = reads.current += 1;
        const reading = staleNow.current;

        try {
            const [answer, relating] = await Promise.all([
                listed ? api.listedResponses(target.did!) : api.responses(target.did!),
                listed ? undefined : api.relations(target.did!).then(page => page.total, () => undefined),
            ]);

            if (mine === reads.current) {
                setResponses(answer);
                setRelated(relating);
                if (reading.size > 0) {
                    setStale(kept => new Set([...kept].filter(did => !reading.has(did))));
                }
                setError('');
                setLoads(count => count + 1);
                // What the indexer shows has been anchored, and waits no more. A
                // confirmation that the reader is a coauthor of the revision of
                // the paper shown waits until the paper's coauthors are shown
                // confirmed, which is said apart.
                const settled = (each: Pending) => each.target === target.did && !each.withdrawn && !confirming(each) && shownIn(answer, each, me.did);

                if (waiting.current.some(settled)) {
                    change(now => now.filter(each => !settled(each)));
                }
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setError(message(failure));
            }
        }
        // A list's row is read again each time the list is.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [api, target.did, me.did, change, confirming, listed, listRead]);

    useEffect(() => {
        load();

        return () => { reads.current += 1; };
    }, [load]);

    // Each time the responses are read, the service is asked about what the
    // reader made that waits, and the indexer about what they took back.
    useEffect(() => {
        if (loads === 0) {
            return undefined;
        }

        let current = true;
        const asked = waiting.current;

        // A withdrawal is a version of an object made before. The service
        // gives no identity of it, so it is the object's last version that the
        // indexer says was attributed or not.
        Promise.all(asked.map(async (each): Promise<'refused' | 'lost' | 'done' | undefined> => {
            const said = await api.state(each.via ?? each.did).catch(() => undefined);
            const never = said?.state === 'none' || said?.state === 'unsupported';
            const read = each.withdrawn ? await api.publication(each.did).catch(() => undefined) : undefined;
            const last = read?.versions[read.versions.length - 1];

            if (last?.outcome === 'unattributed' && last.type === 'delete') {
                return 'refused';
            }
            // A continuation that never counts withdraws nothing: another site continued it first.
            if (each.withdrawn && each.via && never) {
                return read?.state === 'withdrawn' ? 'done' : 'lost';
            }
            if (!each.withdrawn) {
                return never ? 'refused' : undefined;
            }

            return never || read?.state === 'withdrawn' ? 'done' : undefined;
        })).then(answers => {
            const ended = asked.filter((_, at) => answers[at]);

            if (!current || ended.length === 0) {
                return;
            }

            // What the reader took back or made anew meanwhile is not theirs to be told of.
            const told = ended.filter(each => ['refused', 'lost'].includes(String(answers[asked.indexOf(each)]))
                && waiting.current.some(now => now.did === each.did && Boolean(now.withdrawn) === Boolean(each.withdrawn)));

            // A withdrawal the indexer shows stays so for as long as the page is open.
            settle(ended.filter(each => each.withdrawn && answers[asked.indexOf(each)] === 'done').map(each => each.did));
            change(now => now.filter(each => !ended.some(gone => gone.did === each.did && Boolean(gone.withdrawn) === Boolean(each.withdrawn))));
            if (told.length > 0) {
                setUnpublished(said => [...said, ...told.map(each => (answers[asked.indexOf(each)] === 'lost'
                    ? `${each.what ?? 'What you took back'} was not taken back: another site continued it first.`
                    : each.withdrawn
                        ? `${each.what ?? 'What you took back'} was not taken back: its withdrawal was not anchored under a grant in force.`
                        : `${each.what ?? 'What you made of this'} was not published: it was not anchored under a grant in force.`))]);
            }
        });

        return () => { current = false; };
    }, [api, loads, change, settle]);

    const about = { target: target.did, targetVersion: target.versions[target.current ?? 0]?.opid };
    const withdrawn = useContext(Withdrawn);
    // A response of the reader's being moved to another holder is not this site's to take back.
    const moving = useContext(Moving);
    const wasMoving = useRef(moving.where);

    // When the move of one of the reader's responses here arrives, the
    // responses are read again.
    useEffect(() => {
        const before = wasMoving.current;
        const listed = new Set([...read?.boosts.map(each => each.did) ?? [], ...read?.tags.flatMap(each => each.applied?.map(made => made.did) ?? []) ?? []]);
        const arrived = [...before.keys()].filter(did => !moving.where.has(did) && listed.has(did));

        wasMoving.current = moving.where;
        if (arrived.length > 0) {
            staleNow.current = new Set([...staleNow.current, ...arrived]);
            setStale(staleNow.current);
            load();
        }
    }, [moving.where, read, load]);

    // Has a request made, while what it makes is shown as done. Whether it was
    // made: where it was not, what was shown is as it was.
    const send = async (shown: Pending[], act: () => Promise<unknown>): Promise<boolean> => {
        setBusy(true);
        setError('');
        setTrying(shown);
        try {
            await act();

            return true;
        }
        catch (failure) {
            setError(message(failure));

            return false;
        }
        finally {
            setTrying([]);
            setBusy(false);
        }
    };

    const byMe = (each: Publication) => each.memeplex?.author === me.did;
    const at = { target: target.did!, ...(about.targetVersion ? { version: about.targetVersion } : {}) };
    // Makes a response, which waits by the DID the service gives it.
    const make = (what: string, made: Omit<Pending, 'target' | 'did' | 'what'>, publish: () => Promise<string>) => send(
        [{ ...at, did: UNMADE, what, ...made }],
        async () => {
            const did = await publish();

            change(now => [...now, { ...at, did, what, ...made }]);
        },
    );

    const tag = (value: string, what: string) => make(what, { tag: value }, () => api.publish({ kind: 'tag', ...about, tag: value }));
    // A tag on a passage is made on the version the passage was selected in.
    const taggingNow = useRef(tagging);
    const taggingPanel = useRef<HTMLDivElement>(null);

    taggingNow.current = tagging;
    // The panel is where the keyboard is when a passage is chosen to tag.
    useEffect(() => {
        const field = taggingPanel.current?.querySelector('input');

        if (field && !field.disabled) {
            field.focus();
        }
        else {
            taggingPanel.current?.focus();
        }
    }, [tagging]);
    const tagPassage = async (value: string, what: string) => {
        if (!tagging) {
            return;
        }

        const { passage, version: of } = tagging;

        const done = tagging;

        // A passage chosen while this was being published is kept, with the word typed for it.
        if (await make(what, { tag: value, version: of, passage }, () => api.publish({ kind: 'tag', target: target.did, targetVersion: of, tag: value, passage })) && taggingNow.current === done) {
            setPassageWord('');
            onTagged?.(done);
        }
    };
    // Whether the reader is writing what goes with a boost.
    const [boosting, setBoosting] = useState(false);
    // A boost, or with a comment a quote post: a post that names this version,
    // with the comment as its text where there is one. It fails as the
    // composer it is written in shows, which keeps the comment.
    const boost = async (comment: string) => {
        const text = comment.trim();
        const made = { boost: true as const, ...(text ? { text } : {}) };
        const what = text ? 'Your quote post' : 'Your boost';

        setBusy(true);
        setError('');
        setTrying([{ ...at, did: UNMADE, what, ...made }]);
        try {
            const did = await api.publish({ kind: 'post', ...about, ...(text ? { text } : {}) });

            change(now => [...now, { ...at, did, what, ...made }]);
            setBoosting(false);
        }
        finally {
            setTrying([]);
            setBusy(false);
        }
    };

    // What the reader has made of this that this service can take back: made
    // under a grant of theirs to it, whether or not it waits to be anchored. A
    // response made through another client is that client's to withdraw.
    //
    // One already withdrawn here is not among them, though the indexer shows
    // it until that is anchored.
    //
    // A boost has no words of its own. A post of the reader's that quotes
    // this one is among what the indexer lists, and is not undone as a boost:
    // it is their writing.
    //
    // One held elsewhere, by another site or under the reader's own key, is
    // taken back by continuing it here, which needs a grant that allows its
    // kind, and the reader is asked first.
    const ours = (grant: unknown, action: string) => (typeof grant === 'string' && grants.has(grant)) || may(me, action);
    const boosts = all?.boosts
        .filter(each => byMe(each) && each.did && each.memeplex && boosted(each.memeplex)
            && ours(each.memeplex.grant, 'memeplex:post') && !withdrawn.dids.has(each.did) && !moving.where.has(each.did) && !stale.has(each.did)) ?? [];
    const own = (each: Responses['tags'][number]) => each.applied
        ?.filter(made => made.author === me.did && ours(made.grant, 'memeplex:tag') && !withdrawn.dids.has(made.did) && !moving.where.has(made.did) && !stale.has(made.did))
        .map(made => made.did) ?? [];
    // Where each of the reader's responses is changed, by its first DID: its
    // head, and the grant the head is held under.
    const heads = new Map<string, { head: string; grant: unknown }>([
        ...(all?.boosts ?? []).map(each => [each.did!, { head: each.head ?? each.did!, grant: each.memeplex?.grant }] as const),
        ...(all?.tags ?? []).flatMap(each => each.applied ?? []).map(made => [made.did, { head: made.head ?? made.did, grant: made.grant }] as const),
    ]);
    const heldElsewhere = (did: string) => {
        const held = heads.get(did);

        return held !== undefined && !(typeof held.grant === 'string' && grants.has(held.grant));
    };
    // What the reader is being asked about before taking back responses held elsewhere.
    const [askingUndo, setAskingUndo] = useState<{ dids: string[]; what: string; tag?: string } | null>(null);
    // Each tag the reader has put on this, with the objects that apply it, read once.
    const mineByTag = new Map(whole?.tags.map(each => [each.tag, own(each)] as const).filter(([, dids]) => dids.length > 0));
    const tagged = (value: string) => mineByTag.get(value) ?? [];
    const myTags = [...mineByTag.keys()].filter(value => !REACTIONS.some(reaction => reaction.tag === value));

    // What a control of the reader's says of what it shows of theirs: that it
    // waits, or when the indexer says it was anchored, where it has the
    // object's publication. The views of tags give none.
    const made = new Set([...here, ...trying].filter(each => !each.withdrawn).map(each => each.did));
    const said = (dids: string[], shown?: Publication) => (dids.some(did => made.has(did)) ? WAITS : shown && anchoredShown(shown));

    // Takes back responses of the reader's, which are objects they withdraw,
    // whether or not they wait to be anchored. Each is counted as withdrawn as
    // soon as it is, so that where a later one fails, trying once more is of
    // those that are left, and each is kept until the indexer shows it
    // withdrawn or the service says it never will be published.
    //
    // A tag's withdrawal keeps the tag and the version it was put on, so that
    // a coauthor's confirmation taken back is not shown as one.
    // `asked` says the reader was asked, where any of them is held elsewhere.
    const undo = (dids: string[], what: string, tag?: string, asked = false) => {
        const taken = (did: string): Pending => {
            const version = here.find(each => each.did === did && !each.withdrawn)?.version
                ?? read?.tags.find(each => each.tag === tag)?.applied?.find(made => made.did === did)?.version;

            return { target: target.did!, did, withdrawn: true, what, ...(tag !== undefined ? { tag } : {}), ...(tag !== undefined && version ? { version } : {}) };
        };

        if (dids.some(heldElsewhere) && !asked) {
            setAskingUndo({ dids, what, ...(tag !== undefined ? { tag } : {}) });

            return Promise.resolve(false);
        }
        setAskingUndo(null);

        return send(dids.map(taken), async () => {
            for (const did of dids) {
                const at = heads.get(did)?.head ?? did;
                const changed = await api.withdraw(at);
                // Another object than the head is a continuation, which is what the withdrawal waits on.
                const via = changed && changed !== at ? changed : undefined;

                change(now => [...now.filter(each => each.did !== did), { ...taken(did), ...(via ? { via } : {}) }]);
            }
        });
    };

    const undoing = useRef(undo);

    undoing.current = undo;
    // Every tag of the reader's that can be taken back, on a passage or not.
    const removable = (all?.tags ?? []).flatMap(own);
    const toldRemovable = removable.join(' ');

    useEffect(() => {
        onUntag?.({ removable: new Set(removable), busy, remove: (dids, what, tag) => undoing.current(dids, what, tag) });
        // `removable` is made anew at each render; what it says is in `toldRemovable`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toldRemovable, busy, onUntag]);

    // Whether the user can add or remove responses here.
    const acting = Boolean(me.grant) && !past;
    // The boosts counted. A quote the user withdrew is left out from then on,
    // though the indexer lists it until the withdrawal is anchored.
    const counted = (responses?.boosts ?? []).filter(each => !withdrawn.dids.has(each.did ?? '')).length;
    // The tags that have a badge. A badge is the control for its tag.
    const shown = new Set(responses?.tags.map(each => each.tag));
    // The user's tags that no badge counts, because they are on another
    // version than the one shown. They keep a button of their own.
    const badged = new Set(responses?.tags.flatMap(own));
    const unbadged = (value: string) => tagged(value).filter(did => !badged.has(did));
    const boostComposer = acting && boosting && may(me, 'memeplex:post') && (
        <Composer
            label="Add a comment (optional)"
            action="Boost"
            optional
            held={busy}
            draftKey={`boost:${target.did}`}
            onPublish={boost}
            onCancel={() => setBoosting(false)}
        />
    );

    // Saving the publication for later, once what the reader saved has been read,
    // and zapping its author. Both rows offer them alike.
    const saved = saving?.saved?.some(each => each.did === target.did);
    const saveAction = saving?.saved && target.did && (
        <Action
            icon="save"
            label={saved ? 'Remove from saved' : 'Save for later'}
            tip={saved ? 'Remove from saved' : 'Save for later'}
            pressed={Boolean(saved)}
            disabled={savingNow}
            onClick={async () => {
                setSavingNow(true);
                try {
                    setRowSaid((await saving.save(target.did!, !saved)) || '');
                }
                finally {
                    setSavingNow(false);
                }
            }}
        />
    );
    const zap = typeof target.memeplex?.author === 'string' && <Zap author={target.memeplex.author} publication={target.did} icon />;

    if (listed) {
        const replies = read?.replies ?? 0;
        const likes = whole?.tags.find(each => each.tag === LIKE)?.authors.length ?? 0;
        const liked = tagged(LIKE);
        const link = linkTo({ publication: target.did! });
        const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

        // A tooltip says what an action does and, for the reader's own, whether it waits or when it was anchored.
        const tip = (action: string, more?: string) => (more ? `${action}. ${more}` : action);

        return (
            <div className="actions" role="group" aria-label="Actions">
                <div className="icons">
                    {acting && may(me, 'memeplex:reply') && onReply
                        ? <Action icon="reply" label={`Reply, ${replies}`} tip="Reply" count={replies} onClick={onReply} />
                        : <Counted icon="reply" count={replies} words={count(replies, 'reply', 'replies')} />}
                    {onUnboost
                        ? <Action icon="boost" label={`Undo boost, ${counted}`} tip={tip('Undo boost', boosts.length > 0 ? said(boosts.map(each => each.did!), boosts[0]) : undefined)} count={counted} pressed filled={false} onClick={onUnboost} />
                        : acting && boosts.length > 0
                            ? (
                                <Action
                                    icon="boost"
                                    label={`Undo boost, ${counted}`}
                                    tip={tip('Undo boost', said(boosts.map(each => each.did!), boosts[0]))}
                                    count={counted}
                                    pressed
                                    filled={false}
                                    disabled={busy}
                                    onClick={() => undo(boosts.map(each => each.did!), 'Your boost')}
                                />
                            )
                            : acting && may(me, 'memeplex:post')
                                ? <Action icon="boost" label={`Boost, ${counted}`} tip="Boost" count={counted} pressed={false} disabled={busy || boosting} onClick={() => setBoosting(true)} />
                                : <Counted icon="boost" count={counted} words={count(counted, 'boost', 'boosts')} />}
                    {acting && liked.length > 0
                        ? (
                            <Action
                                icon="like"
                                label={`Unlike, ${likes}`}
                                tip={tip('Unlike', said(liked))}
                                count={likes}
                                pressed
                                disabled={busy}
                                onClick={() => undo(liked, 'Your like', LIKE)}
                            />
                        )
                        : acting && may(me, 'memeplex:tag')
                            ? <Action icon="like" label={`Like, ${likes}`} tip="Like" count={likes} pressed={false} disabled={busy} onClick={() => tag(LIKE, 'Your like')} />
                            : <Counted icon="like" count={likes} words={count(likes, 'like', 'likes')} />}
                    {saveAction}
                    {zap}
                    <Action icon="link" label="Copy link" tip="Copy link" onClick={async () => setRowSaid(await copying(link, `Could not copy. The link is ${link}`)())} />
                </div>
                {rowSaid && <span className="muted" role="status">{rowSaid}</span>}
                {askingUndo && (
                    <Ask label="Take this back" busy={busy} onContinue={() => undo(askingUndo.dids, askingUndo.what, askingUndo.tag, true)} onCancel={() => setAskingUndo(null)}>
                        {continuingUndo(askingUndo.what)}
                    </Ask>
                )}
                {error && <p role="alert" className="error">{error}</p>}
                {unpublished.map((each, index) => <p key={index} role="alert" className="error">{each}</p>)}
                {boostComposer}
            </div>
        );
    }

    return (
        <div className="respond">
            {responses && (
                <p className="muted reactions">
                    {/* The count links to the list of boosts it counts. A plain click opens the list in the page. */}
                    {counted > 0 && target.did
                        ? (
                            <a
                                className="tag boosts"
                                href={pathOf({ publication: target.did, boosts: true })}
                                onClick={event => {
                                    if (onBoosts && plainClick(event)) {
                                        event.preventDefault();
                                        onBoosts(version);
                                    }
                                }}
                            >
                                {counted} {counted === 1 ? 'boost' : 'boosts'}
                            </a>
                        )
                        : <span>0 boosts</span>}
                    {/* The count of what states a relation to the object links to that list, and is left out at 0. */}
                    {related !== undefined && related > 0 && target.did && (
                        <a
                            className="tag related"
                            href={pathOf({ publication: target.did, related: true })}
                            onClick={event => {
                                if (onRelated && plainClick(event)) {
                                    event.preventDefault();
                                    onRelated();
                                }
                            }}
                        >
                            {related} related
                        </a>
                    )}
                    {responses.tags.map(each => {
                        // Only what is counted in this badge: the view may be of one version.
                        const mine = own(each);
                        const count = each.authors.length;
                        const label = `${each.tag} ${count}`;
                        const reaction = REACTIONS.find(known => known.tag === each.tag);
                        const what = reaction?.what ?? `Your tag ${each.tag}`;
                        // Highlighted wherever the user is one of the badge's authors.
                        const theirs = each.authors.includes(me.did) ? 'tag mine' : 'tag';
                        const remove = reaction?.undo ?? `Remove tag ${each.tag}`;
                        const add = reaction?.offer ?? `Add tag ${each.tag}`;

                        // The user's own tag is removed by clicking its badge.
                        if (acting && mine.length > 0) {
                            return (
                                <Badge
                                    key={each.tag}
                                    authors={each.authors}
                                    waits={said(mine)}
                                    className="tag mine"
                                    disabled={busy}
                                    label={`${remove}, ${count}`}
                                    pressed
                                    onPress={() => undo(mine, what, each.tag)}
                                >
                                    {label}
                                </Badge>
                            );
                        }
                        // Any other tag is added by clicking its badge. That includes one the
                        // user applied through another client, which only that client can
                        // remove: its badge is highlighted, and this service can add its own.
                        if (acting && may(me, 'memeplex:tag')) {
                            return (
                                <Badge
                                    key={each.tag}
                                    authors={each.authors}
                                    className={theirs}
                                    disabled={busy}
                                    label={`${add}, ${count}`}
                                    pressed={false}
                                    onPress={() => tag(each.tag, what)}
                                >
                                    {label}
                                </Badge>
                            );
                        }

                        return <Badge key={each.tag} authors={each.authors} className={theirs}>{label}</Badge>;
                    })}
                </p>
            )}
            {askingUndo && (
                <Ask label="Take this back" busy={busy} onContinue={() => undo(askingUndo.dids, askingUndo.what, askingUndo.tag, true)} onCancel={() => setAskingUndo(null)}>
                    {continuingUndo(askingUndo.what)}
                </Ask>
            )}
            {acting && tagging && may(me, 'memeplex:tag') && (
                <div className="passage-tag" role="group" aria-label="Tag the passage" tabIndex={-1} ref={taggingPanel}>
                    <Quote exact={tagging.passage.exact} />
                    {REACTIONS.map(reaction => (
                        <button key={reaction.tag} className="quiet" disabled={busy} onClick={() => tagPassage(reaction.tag, `${reaction.what} of a passage`)} aria-label={reaction.offer}>{reaction.tag}</button>
                    ))}
                    <label className="inline">
                        Tag
                        <input value={passageWord} disabled={busy} onChange={event => setPassageWord(event.target.value)} placeholder="a word" />
                    </label>
                    <button className="quiet" disabled={busy || !tagWord(passageWord)} onClick={() => tagPassage(tagWord(passageWord), `Your tag ${tagWord(passageWord)} of a passage`)}>
                        Add tag
                    </button>
                    <button className="quiet" disabled={busy} onClick={() => onTagged?.(tagging)}>Cancel</button>
                </div>
            )}
            {error && <p role="alert" className="error">{error}</p>}
            {unpublished.map((each, index) => <p key={index} role="alert" className="error">{each}</p>)}
            {acting && (
                <>
                    {boosts.length > 0
                        ? (
                            <Action
                                icon="boost"
                                label="Undo boost"
                                tip={said(boosts.map(each => each.did!), boosts[0]) ?? 'Undo boost'}
                                pressed
                                filled={false}
                                disabled={busy}
                                onClick={() => undo(boosts.map(each => each.did!), 'Your boost')}
                            />
                        )
                        : may(me, 'memeplex:post') && !boosting && <Action icon="boost" label="Boost" tip="Boost" pressed={false} disabled={busy} onClick={() => setBoosting(true)} />}
                    {may(me, 'memeplex:tag') && (
                        <>
                            {REACTIONS.filter(reaction => tagged(reaction.tag).length === 0 && !shown.has(reaction.tag)).map(reaction => (
                                <button key={reaction.tag} className="quiet" disabled={busy} onClick={() => tag(reaction.tag, reaction.what)} aria-label={reaction.offer}>{reaction.tag}</button>
                            ))}
                            <label className="inline">
                                Tag
                                <input value={word} disabled={busy} onChange={event => setWord(event.target.value)} placeholder="a word" />
                            </label>
                            <button
                                className="quiet"
                                disabled={busy || !tagWord(word)}
                                onClick={async () => {
                                    if (await tag(tagWord(word), `Your tag ${tagWord(word)}`)) {
                                        setWord('');
                                    }
                                }}
                            >
                                Add tag
                            </button>
                        </>
                    )}
                    {/* The user can always remove their own reaction or tag, whatever their grant allows now.
                        One that no badge counts (it is on another version than the one shown) is removed here. */}
                    {REACTIONS.filter(reaction => unbadged(reaction.tag).length > 0).map(reaction => (
                        <button
                            key={reaction.tag}
                            className="quiet"
                            disabled={busy}
                            title={said(unbadged(reaction.tag))}
                            aria-label={reaction.undo}
                            aria-pressed="true"
                            onClick={() => undo(unbadged(reaction.tag), reaction.what, reaction.tag)}
                        >
                            {reaction.tag} ✓
                        </button>
                    ))}
                    {myTags.filter(value => unbadged(value).length > 0).map(value => (
                        <button
                            key={value}
                            className="quiet"
                            disabled={busy}
                            title={said(unbadged(value))}
                            onClick={() => undo(unbadged(value), `Your tag ${value}`, value)}
                        >
                            Remove tag {value}
                        </button>
                    ))}
                </>
            )}
            {saveAction}
            {zap}
            <button className="quiet" onClick={load}>Refresh counts</button>
            {rowSaid && <span className="muted" role="status">{rowSaid}</span>}
            {boostComposer}
        </div>
    );
}

// The reader's own post or reply, being rewritten. Its kind and what it answers
// stay as they are: an edit that changed them would not be the same object.
//
// `continuing` is what the reader is told where saving continues the
// publication here, which is asked each time before it is saved. `onDone` is
// given the continuation the service made, where it made one.
//
// What is written is kept as a draft under `draftKey`, with `version`, the
// version the editor opened on. A draft of that version is where the editor
// starts. One of another version is offered, since it was written against
// text that has changed since, and is kept unchanged until the user takes it
// up or discards it.
function Edit({ api, publication, continuing, onDone, draftKey, version }: {
    api: Api; publication: Publication; continuing?: string; onDone: (saved?: boolean, continuation?: string | void) => void;
    draftKey?: string; version?: string;
}) {
    // The version the editor opened on. What is saved is an edit of that version,
    // whatever a later read shows.
    const [object] = useState(publication.memeplex!);
    const article = object.text === undefined && object.content !== undefined;
    const draft = useDraft(draftKey);
    // A draft of another version, until the user takes it up or discards it.
    const [older, setOlder] = useState(draft.initial && draft.initial.version !== version ? draft.initial : undefined);
    const kept = draft.initial && !older ? draft.initial.fields : undefined;
    const keptOr = (field: string, otherwise: string) => (typeof kept?.[field] === 'string' ? kept[field] as string : otherwise);
    const [text, setText] = useState(keptOr('text', object.text ?? ''));
    const [title, setTitle] = useState(keptOr('title', object.title ?? ''));
    const [subtitle, setSubtitle] = useState(keptOr('subtitle', typeof object.subtitle === 'string' ? object.subtitle : ''));
    const [summary, setSummary] = useState(keptOr('summary', typeof object.summary === 'string' ? object.summary : ''));
    const was = {
        first: typeof object.firstPublished === 'string' ? object.firstPublished : '',
        original: typeof object.original === 'string' ? object.original : '',
        subtitle: typeof object.subtitle === 'string' ? object.subtitle : '',
        summary: typeof object.summary === 'string' ? object.summary : '',
    };
    const [first, setFirst] = useState(keptOr('firstPublished', was.first));
    const [original, setOriginal] = useState(keptOr('original', was.original));
    // A post or a paper states relations; a reply states none.
    const relatable = object.kind === 'post' || object.kind === 'paper';
    const [relations, setRelations] = useState<RelationEntry[]>(() => relationsKept(kept) ?? relationsIn(object));
    const sameRelations = JSON.stringify(relations) === JSON.stringify(relationsIn(object));
    // Whether a relation being added is still being looked up, which a save waits for.
    const [lookingUp, setLookingUp] = useState(false);
    // A summary is a paper's. An article that was given one keeps the place to change it.
    const summarized = object.kind === 'paper' || typeof object.summary === 'string';
    // The body as the service holds it, once it has been read.
    const [held, setHeld] = useState<string | undefined>(undefined);
    const [body, setBody] = useState('');
    const [busy, setBusy] = useState(false);
    // Whether an image is being stored for what is written.
    const [storing, setStoring] = useState(false);
    const [error, setError] = useState('');
    // Whether the reader is being asked before the edit continues the publication.
    const [asking, setAsking] = useState(false);

    useEffect(() => {
        if (!article) {
            return undefined;
        }

        let stale = false;

        api.content(String((object.content as { cid?: unknown } | undefined)?.cid ?? '')).then(
            read => {
                if (stale) {
                    return;
                }
                if (read === undefined) {
                    setError('The full text is not on this node, so it cannot be changed here.');
                    return;
                }
                setHeld(read);
                setBody(keptOr('body', read));
            },
            failure => { if (!stale) setError(message(failure)); },
        );

        return () => { stale = true; };
        // The body is that of the version the editor was opened on.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [api, article, publication.did]);

    const unchanged = (article
        ? title.trim() === object.title && body === held
            && subtitle.trim() === (typeof object.subtitle === 'string' ? object.subtitle : '')
            && summary.trim() === (typeof object.summary === 'string' ? object.summary : '')
            && first === was.first && original.trim() === was.original
        : text.trim() === object.text) && sameRelations;

    // Kept once an article's body has been read, and not while a draft of
    // another version waits for the user, which would be written over.
    useEffect(() => {
        if (!older && (!article || held !== undefined)) {
            draft.keep({ text, title, subtitle, summary, firstPublished: first, original, ...(article ? { body } : {}), relations }, unchanged, version);
        }
        // `draft` is made again on each render; what it keeps is what changed.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [older, held, text, title, subtitle, summary, first, original, body, relations, unchanged]);

    // Shows a draft's fields in place of what the editor shows.
    const takeUp = (fields: Record<string, unknown> = older!.fields) => {
        const field = (name: string, set: (value: string) => void) => {
            if (typeof fields[name] === 'string') {
                set(fields[name] as string);
            }
        };

        field('text', setText);
        field('title', setTitle);
        field('subtitle', setSubtitle);
        field('summary', setSummary);
        field('firstPublished', setFirst);
        field('original', setOriginal);
        field('body', setBody);
        setRelations(relationsKept(fields) ?? relations);
        setOlder(undefined);
    };
    // Ends a choice between this tab's text and another tab's, and shows the
    // text kept.
    const resolveDraft = (choice: 'theirs' | 'mine') => {
        const now = draft.resolve(choice);

        if (now) {
            takeUp(now.fields);
        }
    };
    const olderNote = older && (
        <p className="muted note">
            You have an unsaved edit of this, written against an earlier version of it. Use it or discard it to edit.{' '}
            <button className="quiet" onClick={() => takeUp()} disabled={article && held === undefined}>Use it</button>{' '}
            <button className="quiet" onClick={() => { draft.discard(); setOlder(undefined); }}>Discard it</button>
        </p>
    );
    const discarding = draftKey && !unchanged && !older && (
        <>{' '}<button className="quiet" disabled={busy} onClick={() => { draft.discard(); onDone(); }}>Discard changes</button></>
    );

    const save = async () => {
        setAsking(false);
        setBusy(true);
        setError('');
        try {
            const { v: _v, author: _author, grant: _grant, relations: _relations, ...unrelated } = object;
            // The relations as the editor leaves them, which an edit without any removes.
            const fields: Record<string, unknown> = { ...unrelated, ...(relatable ? relationsField(relations) : _relations === undefined ? {} : { relations: _relations }) };

            void _v; void _author; void _grant;
            if (!article) {
                const continuation = await api.edit(publication.did!, { ...fields, text: text.trim() });

                draft.discard();
                onDone(true, continuation);
                return;
            }

            // A body that has not changed is the one the entry already refers
            // to. A changed one is sent, and the service stores it.
            const { content, summary: _summary, subtitle: _subtitle, firstPublished: _first, original: _original, ...rest } = fields;

            void _summary; void _subtitle; void _first; void _original;
            const continuation = await api.edit(publication.did!, {
                ...rest,
                title: title.trim(),
                ...(subtitle.trim() ? { subtitle: subtitle.trim() } : {}),
                // A paper has a summary, which may be empty. A post has one or none.
                ...(summary.trim() || object.kind === 'paper' ? { summary: summary.trim() } : {}),
                ...(first ? { firstPublished: first } : {}),
                ...(original.trim() ? { original: original.trim() } : {}),
                ...(body === held ? { content } : { body }),
            });
            draft.discard();
            onDone(true, continuation);
        }
        catch (failure) {
            setError(message(failure));
            setBusy(false);
        }
    };
    // Save asks first where saving continues the publication; the text stays as it is if the reader cancels.
    const saving = () => (continuing ? setAsking(true) : save());
    const ask = asking && continuing && (
        <Ask label="Continue this publication here" onContinue={save} onCancel={() => setAsking(false)}>{continuing}</Ask>
    );

    // Nothing is written while a draft of another version waits for the user,
    // or before an article's body is read, since no draft would keep it.
    const frozen = busy || Boolean(older) || (article && held === undefined);

    if (article) {
        return (
            <div className="composer">
                {olderNote}
                <DraftState status={draft.status} onResolve={resolveDraft} busy={frozen} />
                <label>
                    Title
                    <input value={title} disabled={frozen} onChange={event => setTitle(event.target.value)} />
                </label>
                <label>
                    Subtitle
                    <input value={subtitle} disabled={frozen} maxLength={300} onChange={event => setSubtitle(event.target.value)} />
                </label>
                {summarized && (
                    <label>
                        Summary
                        <textarea value={summary} disabled={frozen} onChange={event => setSummary(event.target.value)} rows={2} />
                    </label>
                )}
                <Draft
                    label="Article"
                    value={body}
                    onChange={setBody}
                    disabled={frozen}
                    rows={14}
                    before={<Heading title={title} subtitle={subtitle} summary={summary} />}
                    onStoring={setStoring}
                />
                <FirstFields date={first} original={original} disabled={frozen} onDate={setFirst} onOriginal={setOriginal} />
                {relatable && <RelationsField api={api} value={relations} onChange={setRelations} onAdding={setLookingUp} disabled={frozen} />}
                {error && <p role="alert" className="error">{error}</p>}
                {ask}
                <button disabled={frozen || storing || lookingUp || !title.trim() || !body.trim() || unchanged || Boolean(original.trim() && !isOriginal(original.trim()))} onClick={saving}>Save</button>{' '}
                <button className="quiet" disabled={busy} onClick={() => onDone()}>Cancel</button>
                {discarding}
            </div>
        );
    }

    return (
        <div className="composer">
            {olderNote}
            <DraftState status={draft.status} onResolve={resolveDraft} busy={frozen} />
            <Draft label="Edit" value={text} onChange={setText} disabled={frozen} rows={3} published={text.trim()} onStoring={setStoring} />
            {relatable && <RelationsField api={api} value={relations} onChange={setRelations} onAdding={setLookingUp} disabled={frozen} />}
            {error && <p role="alert" className="error">{error}</p>}
            {ask}
            <button disabled={frozen || storing || lookingUp || !text.trim() || unchanged} onClick={saving}>Save</button>{' '}
            <button className="quiet" disabled={busy} onClick={() => onDone()}>Cancel</button>
            {discarding}
        </div>
    );
}

// The actions for a selected passage, put just under the end of the
// selection, where the reader is looking, and not after the whole post, which
// in an article can be screens away. They stay where they are in the page's
// order, so the keyboard reaches them as before. Below the selection, because
// a phone shows its own toolbar above it. Where no place can be measured, they
// stay in the flow after the post.
const SELECTION_GAP = 6;

function SelectionMenu({ selection, children }: { selection: unknown; children: ReactNode }) {
    const menu = useRef<HTMLDivElement>(null);
    const [at, setAt] = useState<{ top: number; left?: number; right?: number } | undefined>(undefined);

    useLayoutEffect(() => {
        const place = () => {
            const holder = menu.current?.closest<HTMLElement>('.thread-open');
            const chosen = window.getSelection();
            const range = chosen && chosen.rangeCount > 0 ? chosen.getRangeAt(0) : undefined;

            if (!holder || !range || range.collapsed || typeof range.getClientRects !== 'function') {
                setAt(undefined);
                return;
            }

            const rects = [...range.getClientRects()].filter(each => each.width > 0 || each.height > 0);
            const end = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();

            if (end.width === 0 && end.height === 0) {
                setAt(undefined);
                return;
            }

            const box = holder.getBoundingClientRect();
            const top = end.bottom - box.top + SELECTION_GAP;
            const fromLeft = end.left - box.left;

            // A selection that ends in the right half of the column has the
            // menu end where the selection ends, so that it stays in the column.
            setAt(fromLeft <= box.width / 2
                ? { top, left: Math.max(0, fromLeft) }
                : { top, right: Math.max(0, box.right - end.right) });
        };

        place();
        window.addEventListener('resize', place);
        // What is above the selection can change height without the selection
        // changing, as an image or an embed loads, so the thread is watched too.
        const holder = menu.current?.closest<HTMLElement>('.thread-open');
        const watching = holder && typeof ResizeObserver === 'function' ? new ResizeObserver(place) : undefined;

        watching?.observe(holder!);

        return () => {
            window.removeEventListener('resize', place);
            watching?.disconnect();
        };
    }, [selection]);

    return (
        <div
            ref={menu}
            className={at ? 'selection-menu floating' : 'selection-menu'}
            role="group"
            aria-label="Selected passage"
            style={at
                ? {
                    top: `${at.top}px`,
                    ...(at.left !== undefined ? { left: `${at.left}px`, maxWidth: `calc(100% - ${at.left}px)` } : {}),
                    ...(at.right !== undefined ? { right: `${at.right}px`, maxWidth: `calc(100% - ${at.right}px)` } : {}),
                }
                : undefined}
        >
            {children}
        </div>
    );
}

// A pin of the reader's: the publication it pins, by its first DID, and the
// tag object that pins it, with its head and the grant it is held under,
// which is where it is withdrawn. `waits` marks a pin made here that the
// indexer does not list yet, and `publication` is the publication as the
// indexer lists it, where it does.
interface OwnPin {
    target: string;
    did: string;
    head?: string;
    grant?: string;
    waits?: true;
    publication?: Publication;
}

// The reader's pins and how they are changed. `own` is null until the
// indexer has been read, and for a visitor.
interface Pinning {
    own: OwnPin[] | null;
    // Pins a publication of the reader's, after taking back every other pin.
    pin: (publication: Publication) => Promise<void>;
    // Takes back the reader's pins of a publication.
    unpin: (target: string) => Promise<void>;
}

const Pins = createContext<Pinning | undefined>(undefined);

// The reader's pins as the indexer lists them, with what the reader did here
// that it does not list yet: a pin made here is shown at once, and one taken
// back is not shown. A pin waits until the indexer lists it, and one taken
// back until the indexer shows its tag withdrawn. They are kept with the
// reader's other responses (`Pendings`), so that an open publication's
// responses also settle them. They are read again with the timeline (`reads`).
function usePins(api: Api, me: Me, responding: { all: Pending[]; change: (change: (all: Pending[]) => Pending[]) => void }, reads: number): Pinning {
    const visitor = me === VISITOR;
    const { all, change } = responding;
    const [listed, setListed] = useState<PinnedPublication[] | null>(null);
    const waiting = useRef(all);

    waiting.current = all;
    useEffect(() => {
        if (visitor) {
            return undefined;
        }

        let stale = false;

        api.pinned(me.did).then(page => { if (!stale) setListed(page.publications); }, () => undefined);

        return () => { stale = true; };
    }, [api, me.did, visitor, reads]);

    // A pin listed waits no more. A pin taken back that the indexer does not
    // list waits no more once its tag shows as withdrawn: until its
    // withdrawal is anchored, the indexer may list it again.
    useEffect(() => {
        if (!listed) {
            return undefined;
        }

        let stale = false;
        const shown = new Set(listed.map(each => each.pin.did));
        const pins = waiting.current.filter(each => each.tag === PINNED);
        const made = pins.filter(each => !each.withdrawn && shown.has(each.did));
        const taken = pins.filter(each => each.withdrawn && !shown.has(each.did));

        if (made.length > 0) {
            change(now => now.filter(each => each.withdrawn || !made.some(pin => pin.did === each.did)));
        }
        Promise.all(taken.map(each => api.publication(each.did).then(read => read?.state === 'withdrawn', () => false))).then(done => {
            const ended = taken.filter((_, at) => done[at]);

            if (!stale && ended.length > 0) {
                change(now => now.filter(each => !each.withdrawn || !ended.some(pin => pin.did === each.did)));
            }
        });

        return () => { stale = true; };
    }, [api, listed, change]);

    const own = useMemo((): OwnPin[] | null => {
        if (visitor || listed === null) {
            return null;
        }

        const pins = all.filter(each => each.tag === PINNED);
        const taken = new Set(pins.filter(each => each.withdrawn).map(each => each.did));
        const fromIndexer = listed.filter(each => !taken.has(each.pin.did)).map((each): OwnPin => ({
            target: each.did!, did: each.pin.did, ...(each.pin.head ? { head: each.pin.head } : {}), ...(each.pin.grant ? { grant: each.pin.grant } : {}), publication: each,
        }));
        // What waits, newest first, as the indexer lists pins.
        const made = pins.filter(each => !each.withdrawn && !taken.has(each.did) && !fromIndexer.some(pin => pin.did === each.did)).reverse()
            .map((each): OwnPin => ({ target: each.target, did: each.did, ...(me.grant ? { grant: me.grant } : {}), waits: true }));

        return [...made, ...fromIndexer];
    }, [visitor, listed, all, me.grant]);

    // Takes back one pin. Where another site holds it, the service continues
    // it and withdraws the continuation, which is what the withdrawal waits on.
    const takeBack = useCallback(async (each: OwnPin) => {
        const at = each.head ?? each.did;
        const changed = await api.withdraw(at);
        const via = changed && changed !== at ? changed : undefined;

        change(now => [...now.filter(one => one.did !== each.did), { target: each.target, did: each.did, withdrawn: true, tag: PINNED, what: 'Your pin', ...(via ? { via } : {}) }]);
    }, [api, change]);
    const pin = useCallback(async (publication: Publication) => {
        for (const each of own ?? []) {
            await takeBack(each);
        }

        const version = shownVersion(publication);
        const did = await api.publish({ kind: 'tag', target: publication.did, targetVersion: version, tag: PINNED });

        change(now => [...now, { target: publication.did!, did, ...(version ? { version } : {}), tag: PINNED, what: 'Your pin' }]);
    }, [api, change, own, takeBack]);
    const unpin = useCallback(async (target: string) => {
        for (const each of (own ?? []).filter(one => one.target === target)) {
            await takeBack(each);
        }
    }, [own, takeBack]);

    return useMemo(() => ({ own, pin, unpin }), [own, pin, unpin]);
}

// The publications an author pinned to their profile, newest pin first, each
// marked Pinned, above the tabs of the author's page so that they show
// whichever tab is open. The reader's own (`own`) are shown as their pins
// here leave them; anyone else's are read from the indexer.
function PinnedList({ api, author, own, onOpen }: {
    api: Api; author: string; own?: OwnPin[] | null; onOpen: (publication: Publication, inThread?: boolean) => void;
}) {
    const reads = useContext(Reads);
    const [listed, setListed] = useState<Publication[] | null>(null);
    // The publications pins made here name, which the indexer does not list yet, by DID.
    const [named, setNamed] = useState<Record<string, Publication | null>>({});
    const theirs = own === undefined;

    useEffect(() => {
        if (!theirs) {
            return undefined;
        }

        let stale = false;

        api.pinned(author).then(page => { if (!stale) setListed(page.publications); }, () => { if (!stale) setListed([]); });

        return () => { stale = true; };
    }, [api, author, theirs, reads]);

    const unnamed = (own ?? []).filter(each => !each.publication && named[each.target] === undefined).map(each => each.target);
    const unnamedKey = [...new Set(unnamed)].join(' ');

    useEffect(() => {
        for (const did of unnamedKey ? unnamedKey.split(' ') : []) {
            api.publication(did).then(
                read => setNamed(now => ({ ...now, [did]: read ?? null })),
                () => setNamed(now => ({ ...now, [did]: null })),
            );
        }
    }, [api, unnamedKey]);

    const shown = new Set<string>();
    const items = (own
        ? own.map(each => ({ publication: each.publication ?? named[each.target] ?? undefined, waits: Boolean(each.waits) }))
        : (listed ?? []).map(publication => ({ publication, waits: false })))
        .filter((each): each is { publication: Publication; waits: boolean } => {
            const did = each.publication?.did;

            if (!did || shown.has(did) || each.publication!.state !== 'published') {
                return false;
            }
            shown.add(did);
            return true;
        });

    if (items.length === 0) {
        return null;
    }

    return (
        <section className="pinned" aria-label="Pinned">
            {items.map(({ publication, waits }) => {
                const kind = publication.memeplex?.kind;

                return (
                    <div key={publication.did} className="pinned-item">
                        <p className="muted pin-mark" title={waits ? WAITS : undefined}>Pinned</p>
                        {kind === 'feed' || kind === 'collection'
                            ? (
                                <Collapsed publication={publication} what={kind === 'feed' ? 'Feed' : 'Collection'}>
                                    <Labels publication={publication} />
                                    {kind === 'feed' ? <FeedItem publication={publication} /> : <CollectionItem publication={publication} />}
                                </Collapsed>
                            )
                            : <Post publication={publication} answers onOpen={opened => (opened.did === publication.did ? onOpen(publication, true) : onOpen(opened))} />}
                    </div>
                );
            })}
        </section>
    );
}

function Thread({ api, me, grants, root: opened, mine, waiting, onPublished, onDismiss, onBack, onWithdrawn, onRead, onBoosts, onRelated, onRetract, showing, marked, onlyAtFirst = false, reread = 0, replying }: {
    api: Api; me: Me; grants: Set<string>; root: Publication; mine: boolean; waiting: Waiting[];
    // Changes each time the reader asks to reply from a list: the reply box is brought into view, ready to write in.
    replying?: number;
    // Opens the list of the publications that state a relation to the post,
    // under the post as the thread shows it.
    onRelated?: (shown: Publication) => void;
    // Opens a composer for a retraction of the version of the post shown.
    onRetract?: (shown: Publication) => void;
    // A version of the post that a link asked to show, each time it asked (`n`).
    showing?: { version: string; n: number };
    // Changes when what the reader has waiting may have changed elsewhere, such
    // as a continuation of theirs put away: the thread is read again in place.
    reread?: number;
    // The reply the thread was opened at, which is marked and scrolled to.
    marked?: string;
    // Whether the latest version opens showing only the responses to it, as the user prefers.
    onlyAtFirst?: boolean;
    onPublished: (waiting: Waiting) => void; onDismiss: (did: string) => void; onBack: () => void;
    // Opens the list of the post's boosts, of one version where only that version's responses
    // are shown, under the post as the thread shows it.
    onBoosts?: (version: string | undefined, shown: Publication) => void;
    // Told that the reader withdrew the post, which is then no longer there to show.
    onWithdrawn: () => void;
    // Told each time the thread has been read, with the replies it shows: what its
    // texts embed is read anew, and a reply of the reader's that is shown waits no more.
    onRead?: (shown: string[]) => void;
}) {
    const open = useContext(Opens);
    // The reader's drafts, for whether an edit of the post waits in one.
    const draftStore = useDraftStore();
    // A reply the reader withdrew is shown as withdrawn from when they did.
    const taken = useContext(Withdrawn);
    // Where the reader's objects being moved are going.
    const moving = useContext(Moving);
    // The post as the indexer last showed it, which an edit changes once it is anchored.
    const [root, setRoot] = useState(opened);
    // Whether the reader is choosing where to move the post.
    const [moveShown, setMoveShown] = useState(false);

    // A post opened anew is given as it is at that moment, which may be a later
    // version than the one shown here.
    useEffect(() => { setRoot(opened); }, [opened]);
    const [editing, setEditing] = useState(false);
    // The version shown when the reader saved an edit, until the node reports
    // the edit or the indexer shows another version. Edit is not offered in
    // that time, since the page does not yet have the version just saved.
    const [edited, setEdited] = useState<string | undefined>(undefined);
    const [replies, setReplies] = useState<Reply[] | null>(null);
    const [error, setError] = useState('');
    const reads = useRef(0);
    // What an edit of the reader's says while its chain has not anchored it,
    // as the node has it: none where the node says there is none, and not
    // known until the node has said. A post is another's to edit, or nobody's,
    // until then.
    const [waits, setWaits] = useState<NonNullable<Publication['memeplex']> | null | undefined>(undefined);
    // The node's last version of the reader's post, as last read. It stays the
    // same when that version is anchored.
    const [lastId, setLastId] = useState<string | undefined>(undefined);
    // How many times the thread has been read, for what is read with it.
    const [loads, setLoads] = useState(0);
    // An earlier version of the post that is being looked at, and the post as
    // it was then: it is read from the indexer, which keeps every version.
    const [at, setAt] = useState<string | null>(null);
    const [earlier, setEarlier] = useState<{ of: string; found: Publication | 'no-revision' | null } | null>(null);
    // Whether only what was made of the version shown is shown. What is shown
    // otherwise is all that was made of the post, whichever version each was
    // of: an edit puts nothing out of sight. An earlier version is opened with
    // what was made of it alone, which is what it is opened for. The latest
    // version opens as the user prefers.
    const [only, setOnly] = useState(onlyAtFirst);
    const see = (version: string | null) => {
        setAt(version);
        setOnly(version !== null || onlyAtFirst);
    };
    // The same for each reply of the reader's own that the thread shows.
    const [answers, setAnswers] = useState<Record<string, NonNullable<Publication['memeplex']>>>({});
    // Each marked reply is scrolled into view the first time it is rendered, and
    // not again while it stays marked. When it stops being marked or leaves the
    // page, the record is cleared, so coming back to it scrolls to it again.
    const scrolledTo = useRef<string | undefined>(undefined);
    const toMarked = useCallback((element: HTMLDivElement | null) => {
        if (!element) {
            scrolledTo.current = undefined;

            return;
        }
        if (marked && scrolledTo.current !== marked) {
            scrolledTo.current = marked;
            element.scrollIntoView({ block: 'center' });
        }
    }, [marked]);

    // Where the reader is in the collection they are walking, read with the
    // thread each time it is read, apart from the publication, which is the
    // same in every walk.
    const within = useContext(Walking);
    const [walk, setWalk] = useState<PublishedIn | undefined>(undefined);

    useEffect(() => { setWalk(undefined); }, [opened.did, within]);

    const load = useCallback(async () => {
        const asked = reads.current += 1;

        setLoads(asked);
        // A walk that cannot be read is read again with the thread.
        if (within) {
            api.walk(opened.did!, within).then(found => { if (asked === reads.current) setWalk(found); }, () => undefined);
        }

        try {
            // What the node has of what the reader wrote, which is ahead of the
            // indexer while an edit waits. The page may have been read anew
            // since the edit was made, and only the node still knows of it.
            const own = (each: Publication) => each.did !== undefined && each.memeplex?.author === me.did && each.state === 'published';
            const last = (each: Publication) => lastOf(api, me.did, each);
            // The last version is read at the head the indexer gives now: the
            // publication may have been continued since it was opened. The
            // service is asked first whether a change would go to a
            // continuation of it that waits, which another browser may have
            // made, so that the edit there is the one shown and edited.
            const mine = async (found?: Publication) => {
                const shown = found ?? opened;

                if (!own(shown)) {
                    return undefined;
                }

                const target = await api.target(shown.did!).catch(() => undefined);

                // The service's answer replaces what this browser kept: a
                // continuation it no longer changes is put away.
                if (target) {
                    keepContinued(me.did, shown.did!, target !== (shown.head ?? shown.did) ? target : undefined);
                }

                return last(shown);
            };
            const [thread, [latest, mineLast]] = await Promise.all([
                api.thread(opened.did!),
                api.publication(opened.did!).then(async found => [found, await mine(found)] as const),
            ]);

            // The reader's own replies are read apart, each for itself, so
            // that one the node is slow to give keeps nothing else from showing.
            inTurn(thread.map(reply => reply.publication).filter(own), async reply => {
                const edit = awaited(reply, await last(reply));

                if (asked === reads.current) {
                    setAnswers(current => {
                        const { [reply.did!]: had, ...others } = current;

                        return edit ? { ...others, [reply.did!]: edit } : had ? others : current;
                    });
                }
            });

            if (asked === reads.current) {
                const shown = latest ?? opened;

                onRead?.(thread.flatMap(each => each.publication.did ?? []));
                setReplies(thread);
                if (latest) {
                    setRoot(latest);
                    setEdited(of => (of !== undefined && versionKey(latest) !== of ? undefined : of));
                }
                // Where the node could not say, it is not known that no edit waits.
                setWaits(own(shown) && mineLast === undefined ? undefined : awaited(shown, mineLast));
                if (mineLast !== undefined) {
                    setLastId(mineLast.versionId);
                    setEdited(undefined);
                }
                setError('');
            }
        }
        catch (failure) {
            if (asked === reads.current) {
                setError(message(failure));
            }
        }
    }, [api, opened, me.did, onRead, within]);

    useEffect(() => {
        load();

        return () => { reads.current += 1; };
    }, [load]);

    // Read again in place, so that drafts are kept, when the reader's own
    // pending edits may have changed.
    const readAt = useRef(reread);

    useEffect(() => {
        if (reread !== readAt.current) {
            readAt.current = reread;
            load();
        }
    }, [reread, load]);

    // A reply the indexer shows is a publication, and no longer waits.
    const shown = new Set(replies?.map(each => each.publication.did));

    // A passage selected in the text, and what the reader is told where one
    // that was selected cannot be responded to.
    const [selected, setSelected] = useState<{ passage: Passage; version: string } | { refused: string } | undefined>(undefined);
    // The passage a reply or review being written is about, on the version it
    // was selected in; `n` counts each time one is chosen.
    // The passage a reply is about, which the reply's draft keeps.
    const [quoting, setQuoting] = useState<{ passage: Passage; version: string; review: boolean; n: number } | null>(
        () => quotingIn(draftStore.draftOf(`reply:${opened.did}`)?.fields),
    );
    // The passage being tagged.
    const [tagging, setTagging] = useState<{ passage: Passage; version: string } | undefined>(undefined);
    // The tags on the post, from Respond.
    const [tags, setTags] = useState<Responses['tags']>([]);
    // The passages last shown by a mark, and each time one is (`n`).
    const [focused, setFocused] = useState<{ ids: string[]; n: number } | null>(null);
    const composing = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!replying) {
            return;
        }

        composing.current?.scrollIntoView?.({ block: 'center' });
        composing.current?.querySelector('textarea')?.focus();
    }, [replying]);
    // How Respond takes back the reader's tags on a passage.
    const [untag, setUntag] = useState<Untag>();
    const thread = useRef<HTMLElement>(null);

    // A reply that gives a verdict is a review of the revision it answers. A
    // reply about a passage is made on the version the passage was selected in.
    const reply = async (text: string, verdict?: string) => {
        const quoted = quoting;
        const targetVersion = quoted?.version ?? root.versions[root.current ?? 0]?.opid;
        const passage = quoted?.passage;
        const did = await api.publish({ kind: 'reply', target: root.did, targetVersion, text, ...(verdict ? { verdict } : {}), ...(passage ? { passage } : {}) });

        onPublished({ did, text, target: root.did, ...(verdict ? { verdict } : {}), ...(passage ? { passage, ...(targetVersion ? { version: targetVersion } : {}) } : {}) });
        // A passage chosen while this was being published is kept for the next reply.
        setQuoting(now => (now === quoted ? null : now));
    };

    // The versions of the post a reader may look at: each one that was
    // published, in the order they were. One that was never attributed is none.
    const revisions = root.versions.filter(each => each.outcome === 'attributed' && each.type !== 'delete' && typeof each.opid === 'string');
    const latest = shownVersion(root);
    // One asked for is looked at whether or not it is among them: where it is
    // not in the history, that is said, and the latest is not shown in its place.
    const looking = at !== null && at !== latest ? at : null;
    const then = looking && earlier?.of === looking ? earlier.found : undefined;
    // The sites of an earlier version shown: the one that made that version.
    const sitesThen = useSites(api, root, looking ?? undefined, loads);

    // The latest version is hidden while an earlier one is shown, so a recording in it stops.
    useEffect(() => {
        if (looking) {
            pausePlaying();
        }
    }, [looking]);

    // A link that names a version of the post shows that version, or the latest where it is the one shown.
    useEffect(() => {
        // The version is kept even where it is the latest now, so that a later version read afterwards does not replace it.
        if (showing) {
            setAt(showing.version);
            setOnly(showing.version !== latest || onlyAtFirst);
        }
        // Each time a link asks, and not when the post is read again.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [showing?.n]);

    useEffect(() => {
        if (!looking) {
            return undefined;
        }

        let stale = false;

        api.revision(root.did!, looking).then(
            found => { if (!stale) setEarlier({ of: looking, found: found ?? null }); },
            () => { if (!stale) setEarlier({ of: looking, found: null }); },
        );

        return () => { stale = true; };
    }, [api, root.did, looking]);

    // The replies that answered a version: each that named it, with what was
    // said in answer to that reply.
    const answering = (version: string) => {
        let kept = false;

        return (replies ?? []).filter(each => {
            if (each.depth === 1) {
                kept = each.publication.memeplex?.targetVersion === version;
            }

            return kept;
        });
    };
    // The replies listed: all of them, or those of the version shown where the filter is on.
    const listed = only && (looking ?? latest) ? answering((looking ?? latest) as string) : replies ?? [];
    const versions = (revisions.length > 1 || looking) && (
        <label className="inline versions">
            Version
            <select value={looking ?? latest ?? ''} onChange={event => see(event.target.value === latest ? null : event.target.value)}>
                {looking && !revisions.some(each => each.opid === looking) && <option value={looking}>not in the history</option>}
                {revisions.map((each, index) => (
                    <option key={each.opid} value={each.opid}>
                        {index + 1} of {revisions.length}
                        {each.position?.time ? `, ${new Date(each.position.time).toLocaleString()}` : ''}
                        {each.opid === latest ? ' (latest)' : ''}
                    </option>
                ))}
            </select>
        </label>
    );

    // A post the reader withdrew is shown as the indexer will show it once
    // that is anchored, at any version, with nothing to answer or change.
    const gone = root.state === 'withdrawn' || taken.dids.has(root.did ?? '');
    // How a retraction of a version shown is begun, where the reader may publish one.
    const retracting = onRetract && may(me, 'memeplex:post') && !gone ? onRetract : undefined;
    // Where the post is being moved to, where it is.
    const movingTo = moving.where.get(root.did ?? '');
    // Pinning the reader's own published publication to their profile, and
    // unpinning it. The pages pin one publication: pinning another takes the
    // pin back from the one pinned, which the reader is asked about first, as
    // they are about unpinning a pin another site holds.
    const pins = useContext(Pins);
    const [askingPin, setAskingPin] = useState<'pin' | 'unpin' | null>(null);
    const [pinning, setPinning] = useState(false);
    const [pinError, setPinError] = useState('');
    const pinnable = Boolean(pins?.own && root.did && root.memeplex?.author === me.did && root.state === 'published' && !gone
        && may(me, 'memeplex:tag') && shownVersion(root) && PINNABLE.includes(String(root.memeplex.kind)));
    const pinsHere = pins?.own?.filter(each => each.target === root.did) ?? [];
    const pinsElsewhere = pins?.own?.filter(each => each.target !== root.did) ?? [];
    const heldOff = (list: OwnPin[]) => list.some(each => !(each.grant !== undefined && grants.has(each.grant)));
    const changePin = async (which: 'pin' | 'unpin') => {
        setPinning(true);
        setPinError('');
        try {
            if (which === 'pin') {
                await pins!.pin(root);
            }
            else {
                await pins!.unpin(root.did!);
            }
            setAskingPin(null);
        }
        catch (failure) {
            setPinError(message(failure));
        }
        finally {
            setPinning(false);
        }
    };
    const pinAct = () => {
        if (pinsHere.length > 0) {
            if (heldOff(pinsHere)) {
                setAskingPin('unpin');
            }
            else {
                void changePin('unpin');
            }
        }
        else if (pinsElsewhere.length > 0) {
            setAskingPin('pin');
        }
        else {
            void changePin('pin');
        }
    };

    // An editor open when the post stops being the reader's to change, by a
    // move from here or another tab or a grant that ends, is closed: what it
    // saved would be refused, or written under a holder that does not hold it.
    useEffect(() => {
        if (!mine) {
            setEditing(false);
        }
    }, [mine]);
    // The post as the reader's pending edit leaves it, or as the indexer shows it where no edit is pending.
    const current: Publication = waits ? pendingAs(root, waits) : root;
    const asGone = (publication: Publication): Publication => (gone ? { ...publication, state: 'withdrawn' } : publication);

    // Where the reader's post is not held here under their grant in force, a
    // change to it continues it here, which the reader is asked about first.
    // One the service has continued already, and whose continuation waits, is
    // changed there.
    const elsewhere = mine && !grants.has(String(root.memeplex?.grant)) && readContinued(me.did)[root.did!] === undefined;
    // The holder of the latest version shown, which the edit and withdrawal
    // dialogs name: the reader's edit that waits where it is shown, as `Post`
    // shows it, and otherwise the last attributed version.
    const sites = useSites(api, root, waits && edited === undefined && lastId !== undefined
        ? lastId
        : root.current === undefined ? undefined : root.versions[root.current]?.opid, loads);
    // The other site that holds it, where it has confirmed its address; this
    // site, holding it under a grant that ended, is not named as another.
    const holderHost = sites.held && !sites.held.here ? hostOf(sites.held.site) : undefined;
    const [askingWithdrawal, setAskingWithdrawal] = useState(false);
    // Whether the reader is choosing a collection of theirs to add the post to.
    const [collecting, setCollecting] = useState(false);
    // A publication of the reader's own that states relations can be added to a collection of theirs,
    // except while a move of it waits, since marking it would change it.
    const collectable = root.memeplex?.author === me.did && root.state === 'published' && !gone && me.grant !== undefined
        && RELATING.includes(String(root.memeplex?.kind)) && !movingTo;
    const [withdrawing, setWithdrawing] = useState(false);
    const [withdrawError, setWithdrawError] = useState('');

    const withdrawNow = async () => {
        try {
            const changed = root.memeplex?.kind === 'collection' ? await api.withdrawCollection(root.did!) : await api.withdraw(root.did!);

            if (changed && changed !== (root.head ?? root.did)) {
                keepContinued(me.did, root.did!, changed);
            }
            onWithdrawn();

            return undefined;
        }
        catch (failure) {
            return message(failure);
        }
    };
    const withdraw = async () => {
        if (!elsewhere) {
            return withdrawNow();
        }
        setWithdrawError('');
        setAskingWithdrawal(true);

        return undefined;
    };
    const withdrawAsked = async () => {
        setWithdrawing(true);

        const failed = await withdrawNow();

        setWithdrawing(false);
        setAskingWithdrawal(false);
        setWithdrawError(failed ?? '');
    };

    // Passages: docs/plans/memeplex-1436.md, "Passages". The post shown is
    // the version looked at, or the latest; while an edit of the reader's
    // waits, what is shown is not a version that anything can be about, and
    // nothing is marked.
    const viewed = looking ? (then && then !== 'no-revision' ? then : undefined) : !gone && !waits && edited === undefined ? root : undefined;
    const viewedVersion = viewed && shownVersion(viewed);
    const viewedObject = viewed?.memeplex;
    const bodied = viewedObject !== undefined && viewedObject.text === undefined && viewedObject.content !== undefined && viewedObject.kind !== 'collection';
    const viewedCid = bodied ? (viewedObject.content as { cid?: unknown } | undefined)?.cid : undefined;
    const [bodyRead, setBodyRead] = useState<{ cid: string; bytes?: Uint8Array } | null>(null);

    useEffect(() => {
        if (typeof viewedCid !== 'string') {
            return undefined;
        }

        let stale = false;

        api.body(viewedCid).then(
            bytes => { if (!stale) setBodyRead({ cid: viewedCid, bytes }); },
            () => { if (!stale) setBodyRead({ cid: viewedCid }); },
        );

        return () => { stale = true; };
    }, [api, viewedCid]);

    // The source text of the version shown, as bytes, and as text where it is
    // UTF-8, which is what marks and selections are placed in.
    const viewedText = viewedObject && !bodied && typeof viewedObject.text === 'string' ? viewedObject.text : undefined;
    const viewedBytes = bodied ? (bodyRead?.cid === viewedCid ? bodyRead?.bytes : undefined) : undefined;
    const source = useMemo(() => {
        if (viewedText !== undefined) {
            return { bytes: new TextEncoder().encode(viewedText), text: viewedText };
        }
        if (viewedBytes) {
            return { bytes: viewedBytes, text: exactText(viewedBytes) };
        }

        return undefined;
    }, [viewedText, viewedBytes]);
    const offsets = useMemo(() => (source?.text !== undefined ? offsetsIn(source.text) : undefined), [source]);

    // Where each response's passage is in the version shown: by its offsets
    // where it was made on that version and holds there, and, where it was made
    // on another version and every response is shown, where its quote occurs
    // exactly once. One that is not placed is a response on the whole version.
    const placing = useMemo(() => {
        // Each passage placed, by its range, with what is on it.
        const ranges = new Map<string, { range: PassageRange; replies: string[]; tags: { tag: string; author: string; dids: string[] }[]; labels: string[] }>();
        // The passage each reply is about, by the reply's DID.
        const quotes = new Map<string, { exact: string; id: string }>();

        if (!source || !viewedVersion) {
            return { ranges, quotes };
        }

        const place = (passage: unknown, made: unknown) => {
            const range = made === viewedVersion
                ? passageIn(source.bytes, passage)
                : !only && typeof made === 'string' ? againIn(source.bytes, (passage as { exact?: unknown } | undefined)?.exact) : undefined;

            if (!range) {
                return undefined;
            }

            const id = `${range.start}-${range.end}`;

            if (!ranges.has(id)) {
                ranges.set(id, { range, replies: [], tags: [], labels: [] });
            }

            return { id, on: ranges.get(id)!, exact: (passage as Passage).exact };
        };

        for (const each of replies ?? []) {
            const object = each.publication.memeplex;
            // A reply the reader withdrew is not on its passage, though the indexer lists it for a while.
            // Only a published reply: a withdrawn one keeps its last object, passage and all.
            const placed = each.depth === 1 && each.publication.state === 'published' && object?.passage !== undefined && each.publication.did && !taken.dids.has(each.publication.did)
                ? place(object.passage, object.targetVersion)
                : undefined;

            if (placed) {
                placed.on.replies.push(each.publication.did!);
                quotes.set(each.publication.did!, { exact: placed.exact, id: placed.id });
            }
        }
        // The reader's own that wait are shown only under the latest version.
        // One the service says will never be published is not on its passage.
        for (const each of looking ? [] : waiting) {
            const placed = each.target === root.did && each.passage && !each.failed ? place(each.passage, each.version) : undefined;

            if (placed) {
                placed.on.replies.push(each.did);
                quotes.set(each.did, { exact: placed.exact, id: placed.id });
            }
        }
        for (const group of tags) {
            for (const made of group.applied ?? []) {
                const placed = made.passage !== undefined ? place(made.passage, made.version) : undefined;

                const known = placed?.on.tags.find(each => each.tag === group.tag && each.author === made.author);

                if (known) {
                    known.dids.push(made.did);
                }
                else if (placed) {
                    placed.on.tags.push({ tag: group.tag, author: made.author, dids: [made.did] });
                }
            }
        }
        // Labels are on the version shown.
        for (const label of viewed?.labels ?? []) {
            const placed = label.passage !== undefined ? place(label.passage, viewedVersion) : undefined;

            if (placed && !placed.on.labels.includes(label.tag)) {
                placed.on.labels.push(label.tag);
            }
        }

        return { ranges, quotes };
    }, [source, viewedVersion, only, replies, waiting, root.did, tags, viewed?.labels, taken.dids, looking]);

    // The marks, where the source is text whose offsets can be counted.
    // Each named for what pressing it shows.
    const marks = useMemo(() => (offsets ? [...placing.ranges].flatMap(([id, { range, replies: on, tags: tagged, labels }]): Mark[] => {
        const start = offsets.toUtf16(range.start);
        const end = offsets.toUtf16(range.end);
        const counted = (count: number, one: string, many: string) => (count === 0 ? [] : [`${count} ${count === 1 ? one : many}`]);
        const what = [...counted(on.length, 'reply', 'replies'), ...counted(tagged.length, 'tag', 'tags'), ...counted(labels.length, 'label', 'labels')].join(' and ');

        return start !== undefined && end !== undefined
            ? [{ id, start, end, name: `Show ${what || 'what is'} on this passage`, ...(labels.length > 0 ? { labels } : {}) }]
            : [];
    }) : []), [offsets, placing]);

    // A mark is opened by a click, Enter or Space, never by focus alone.
    const onMark = useCallback((ids: string[]) => {
        setFocused(now => ({ ids, n: (now?.n ?? 0) + 1 }));
    }, []);

    // Where the keyboard goes back to when what it was on goes away: the
    // first mark of a passage, or the thread where the passage has none.
    const [returnTo, setReturnTo] = useState<{ id?: string; n: number }>();
    const backTo = (id?: string) => setReturnTo(now => ({ ...(id ? { id } : {}), n: (now?.n ?? 0) + 1 }));

    useEffect(() => {
        if (!returnTo) {
            return;
        }

        const found = returnTo.id
            ? [...thread.current?.querySelectorAll<HTMLElement>('mark.passage[tabindex]') ?? []].find(each => each.dataset.marks?.split(' ').includes(returnTo.id!))
            : undefined;

        (found ?? thread.current)?.focus({ preventScroll: Boolean(found) });
    }, [returnTo]);
    const focusedReplies = new Set(focused?.ids.flatMap(id => placing.ranges.get(id)?.replies ?? []) ?? []);

    // The first reply on a mark chosen is scrolled to.
    useEffect(() => {
        if (focused) {
            thread.current?.querySelector('[data-focused="true"]')?.scrollIntoView({ block: 'center' });
        }
    }, [focused]);

    // Shows a passage's mark in the text.
    const showMark = (id: string) => () => {
        const found = [...thread.current?.querySelectorAll<HTMLElement>('mark.passage') ?? []].find(each => each.dataset.marks?.split(' ').includes(id));

        if (found) {
            found.focus({ preventScroll: true });
            found.scrollIntoView({ block: 'center' });
        }
    };
    // The passages that have a mark in the version shown, as the text last
    // told. One placed with no mark (it covers only what is not shown, such as
    // a link's address) is treated as not placed.
    const [rendered, setRendered] = useState<{ version?: string; ids: string }>({ ids: '' });
    const onMarked = useCallback((ids: string[]) => {
        const key = ids.join(' ');

        setRendered(now => (now.version === viewedVersion && now.ids === key ? now : { version: viewedVersion, ids: key }));
    }, [viewedVersion]);
    const withMark = new Set(rendered.version === viewedVersion ? rendered.ids.split(' ').filter(Boolean) : []);
    const quoteOf = (did: string | undefined) => {
        const found = did ? placing.quotes.get(did) : undefined;
        const quoted = found && withMark.has(found.id) ? found : undefined;

        return quoted && { exact: quoted.exact, onShow: showMark(quoted.id) };
    };

    // A reply to a reply quotes that reply's text, which is shown in the thread.
    const nestedQuote = (each: Reply) => {
        const object = each.publication.memeplex;
        // The target can be any object of the parent's chain.
        const parent = each.depth > 1 && typeof object?.target === 'string'
            ? replies?.find(other => other.publication.did === object.target || other.publication.chain?.includes(object.target as string))?.publication
            : undefined;
        const text = parent?.memeplex?.text;

        if (!parent || typeof text !== 'string' || object?.passage === undefined) {
            return undefined;
        }

        const range = object.targetVersion === shownVersion(parent)
            ? passageIn(text, object.passage)
            : passageAgain(text, (object.passage as { exact?: unknown }).exact);

        return range && { exact: (object.passage as Passage).exact };
    };

    // A passage is selected to respond to only in the latest version, which
    // is the one responses are made on, by a reader who can respond.
    const responding = !looking && viewed !== undefined && (may(me, 'memeplex:reply') || may(me, 'memeplex:tag'));
    const onSelect = useCallback((range: { start: number; end: number } | undefined) => {
        if (!range || !source || source.text === undefined || !offsets || !viewedVersion) {
            setSelected(undefined);
            return;
        }

        const start = offsets.toBytes(range.start);
        const end = offsets.toBytes(range.end);
        const exact = source.text.slice(range.start, range.end);

        if ([...exact].length > PASSAGE_LIMIT) {
            setSelected({ refused: `A passage can be at most ${PASSAGE_LIMIT.toLocaleString('en')} characters. Select less of the text.` });
            return;
        }

        const passage = start !== undefined && end !== undefined ? { start, end, exact } : undefined;

        setSelected(passage && passageIn(source.bytes, passage) ? { passage, version: viewedVersion } : undefined);
    }, [source, offsets, viewedVersion]);
    const passageView: PassageView | undefined = viewed?.did && viewedVersion && source?.text !== undefined
        ? { did: viewed.did, version: viewedVersion, text: source.text, marks, onMark, onMarked, ...(responding ? { onSelect } : {}) }
        : undefined;
    const respondTo = (how: 'reply' | 'review' | 'tag') => {
        if (!selected || !('passage' in selected)) {
            return;
        }
        if (how === 'tag') {
            setTagging(selected);
        }
        else {
            setQuoting(now => ({ ...selected, review: how === 'review', n: (now?.n ?? 0) + 1 }));
        }
        setSelected(undefined);
        document.getSelection()?.removeAllRanges();
    };

    // The composer is brought into view, ready to write in, when a passage is
    // chosen for it. A passage a draft kept (`n` 0) was not chosen now.
    useEffect(() => {
        if (!quoting || quoting.n === 0) {
            return;
        }

        const field = composing.current?.querySelector<HTMLElement>(quoting.review ? 'input' : 'textarea');

        composing.current?.scrollIntoView({ block: 'center' });
        field?.focus();
        // Each time a passage is chosen.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [quoting?.n]);

    // What is on the passages last chosen that the thread does not list: tags and labels.
    const onFocused = focused?.ids.flatMap(id => placing.ranges.get(id) ?? []) ?? [];
    const focusedTags = onFocused.flatMap(each => each.tags);
    const focusedLabels = [...new Set(onFocused.flatMap(each => each.labels))];

    // What is on the passages last chosen, under whichever version is shown.
    // Only the latest offers to take back the reader's own tags, as a badge
    // does, and not while a response is being made or taken back.
    const onPassage = (focusedTags.length > 0 || focusedLabels.length > 0) && (
        <p className="muted note on-passage">
            {focusedTags.length > 0 && <>Tagged here: {focusedTags.map((each, index) => {
                const removing = looking || !untag ? [] : each.dids.filter(did => untag.removable.has(did));

                return (
                    <span key={`${each.tag} ${each.author}`}>
                        {index > 0 && '; '}<span className="tag">{each.tag}</span> by <Identity did={each.author} />
                        {removing.length > 0 && (
                            <>
                                {' '}
                                <button className="quiet" aria-label={`Remove tag ${each.tag} from this passage`} disabled={untag!.busy} onClick={() => void untag!.remove(removing, `Your tag ${each.tag} of a passage`, each.tag).then(done => { if (done) backTo(focused?.ids[0]); })}>
                                    Remove
                                </button>
                            </>
                        )}
                    </span>
                );
            })}. </>}
            {focusedLabels.length > 0 && <>Labelled here: {focusedLabels.join(', ')}.</>}
        </p>
    );

    // The reader's tags on a passage that has no mark in the latest version,
    // because an edit removed or repeated its words, or because only the
    // responses to this version are shown. They are not counted in the badges
    // either, so they are taken back here. Listed once the passages are placed.
    // The passage's words are not shown, because nothing has checked them.
    const placedTags = new Set([...placing.ranges].filter(([id]) => withMark.has(id)).flatMap(([, each]) => each.tags.flatMap(on => on.dids)));
    const placingKnown = !viewed || !bodied || bodyRead?.cid === viewedCid;
    const unplaced = looking || !untag || !placingKnown ? [] : tags.flatMap(group => (group.applied ?? [])
        .filter(made => made.passage !== undefined && untag.removable.has(made.did) && !placedTags.has(made.did))
        .map(made => ({ tag: group.tag, did: made.did })));
    const offPassage = unplaced.length > 0 && (
        <p className="muted note off-passage">
            Your tags on passages not marked here:{' '}
            {unplaced.map((each, index) => (
                <span key={each.did}>
                    {index > 0 && '; '}<span className="tag">{each.tag}</span>{' '}
                    <button className="quiet" aria-label={`Remove your tag ${each.tag} on a passage`} disabled={untag!.busy} onClick={() => void untag!.remove([each.did], `Your tag ${each.tag} of a passage`, each.tag).then(done => { if (done) backTo(); })}>
                        Remove
                    </button>
                </span>
            ))}
        </p>
    );

    // The latest version, with all that is made of it; or an earlier one: the
    // post as it was and what was made of it then, of which nothing is made
    // from here and nothing is changed. What the reader has made of the post
    // and is waiting on is kept between the two.
    return (
        <section ref={thread} className="thread-open" tabIndex={-1}>
            <button className="quiet" onClick={onBack}>Back</button>{' '}
            {looking
                ? <button className="quiet" onClick={() => see(null)}>Latest version</button>
                : <button className="quiet" onClick={() => { api.reread(); load(); }}>Refresh</button>}{' '}
            {versions}
            {/* A thread opened at a reply starts at a reply only where the walk up its conversation could go no further. */}
            {marked && root.memeplex?.kind === 'reply' && <p className="muted note">The start of this conversation could not be read, so the thread begins at the earliest reply that could.</p>}
            {marked && replies !== null && !listed.some(each => each.publication.did === marked) && (
                <p className="muted note">The reply you opened is not shown in this thread.</p>
            )}
            {/* A retraction by the post's own author is said first, whichever version is shown. */}
            {root.related && <Retracted related={root.related} />}
            {looking && <p className="muted note">An earlier version of this.</p>}
            {looking && then === undefined && <p className="muted">Reading that version.</p>}
            {looking && then === null && <p role="alert" className="error">That version could not be read.</p>}
            {looking && then === 'no-revision' && <p className="muted">That version is no longer in its history.</p>}
            {looking && then && then !== 'no-revision' && (
                <>
                    <Passages.Provider value={passageView}>
                        <Post publication={asGone(then)} full={api} past opened onRetract={retracting && (() => retracting(then))} />
                    </Passages.Provider>
                    <div aria-live="polite">{onPassage}</div>
                    <SitesLine sites={sitesThen} />
                    {/* What the author stated about the publication is of the publication, whichever version is shown. */}
                    {(then.related ?? root.related) && <AuthorRelated related={(then.related ?? root.related)!} />}
                    <WalkLine walk={walk} />
                    <InCollections publishedIn={then.publishedIn ?? root.publishedIn} walk={walk} />
                </>
            )}
            {/* The latest is put out of sight while an earlier version is looked at, and
                not put away: what the reader was writing of it, and what they have
                made of it that waits, is there when they come back. */}
            <div hidden={Boolean(looking)}>
                {/* The reader's own post is shown as their edit leaves it, with a tooltip saying that the edit waits. */}
                <Reads.Provider value={loads}>
                    <Passages.Provider value={looking ? undefined : passageView}>
                        <Post
                            publication={asGone(current)}
                            full={api}
                            waiting={Boolean(waits) || edited !== undefined}
                            // The node's last version of it, until a save makes that out of date.
                            pending={waits && edited === undefined ? lastId : undefined}
                            reader={me}
                            opened
                            // A reply opened alone shows what it replies to.
                            answers
                            // A boost that is open is opened no further: a click on it goes to the post it is of.
                            onOpen={root.memeplex && boosted(root.memeplex) ? open : undefined}
                            onWithdraw={mine && root.state === 'published' ? withdraw : undefined}
                            // Offered for a post of the reader's own that is not being moved: whether
                            // this site holds it, under which grant, is asked of the service when chosen.
                            onMove={root.memeplex?.author === me.did && root.state === 'published' && !gone && !movingTo ? () => setMoveShown(true) : undefined}
                            onRetract={retracting && (() => retracting(root))}
                            onCollect={collectable ? () => setCollecting(true) : undefined}
                            onPin={pinnable ? { pinned: pinsHere.length > 0, act: pinAct } : undefined}
                        />
                    </Passages.Provider>
                    {selected && (
                        <SelectionMenu selection={selected}>
                            {'refused' in selected
                                ? <span className="muted" role="status">{selected.refused}</span>
                                : (
                                    <>
                                        {may(me, 'memeplex:reply') && <button className="quiet" onClick={() => respondTo('reply')}>Reply to this</button>}
                                        {may(me, 'memeplex:tag') && <button className="quiet" onClick={() => respondTo('tag')}>Tag this</button>}
                                        {may(me, 'memeplex:reply') && root.memeplex?.kind === 'paper' && <button className="quiet" onClick={() => respondTo('review')}>Review this</button>}
                                    </>
                                )}
                        </SelectionMenu>
                    )}
                    <div aria-live="polite">{!looking && onPassage}</div>
                    {offPassage}
                    <SitesLine sites={sites} />
                    {root.related && <AuthorRelated related={root.related} />}
                    <WalkLine walk={walk} />
                    <InCollections publishedIn={root.publishedIn} walk={walk} />
                </Reads.Provider>
                {collecting && collectable && <AddToCollection api={api} me={me} publication={root} onClose={() => setCollecting(false)} />}
                {askingWithdrawal && (
                    <Ask label="Withdraw this publication" busy={withdrawing} onContinue={withdrawAsked} onCancel={() => setAskingWithdrawal(false)}>
                        {continuingWithdrawal(kindIn(root.memeplex), root.memeplex?.grant, holderHost)}
                    </Ask>
                )}
                {withdrawError && <p role="alert" className="error">{withdrawError}</p>}
                {askingPin && (
                    <Ask
                        label={askingPin === 'pin' ? 'Pin to profile' : 'Unpin from profile'}
                        busy={pinning}
                        onContinue={() => void changePin(askingPin)}
                        onCancel={() => setAskingPin(null)}
                    >
                        {askingPin === 'pin'
                            ? `Memepool pins one publication to your profile. Pinning this unpins the one pinned now.${heldOff(pinsElsewhere) ? ' That pin is held by another site: unpinning it continues it here, and the other site can no longer change it.' : ''}`
                            : 'This pin is held by another site. Unpinning it continues it here, and the other site can no longer change it.'}
                    </Ask>
                )}
                {pinError && <p role="alert" className="error">{pinError}</p>}
                {elsewhere && !gone && !movingTo && (
                    <p className="muted note">This {kindIn(root.memeplex)} is held {heldBy(root.memeplex?.grant, holderHost)}. Changing it here continues it under your grant to this site.</p>
                )}
                {movingTo && <p className="muted note" title={WAITS}>Moving to {movingTo}.</p>}
                {moveShown && !movingTo && !gone && (
                    <section className="card" aria-label="Move this publication">
                        <Mover api={api} did={root.did} onMoved={(made, ended) => { moving.add(made, ended); if (made.length > 0) setMoveShown(false); }} onClose={() => setMoveShown(false)} />
                    </section>
                )}
                {/* An edit is made of the post's last version, pending or not, so Edit is offered only
                    once the node has said which version that is. */}
                {mine && !gone && (current.memeplex?.text !== undefined || current.memeplex?.content !== undefined) && !editing && edited === undefined && waits !== undefined && (
                    <button className="quiet" onClick={() => setEditing(true)}>{draftStore.draftOf(`edit:${root.did}`) ? 'Continue editing' : 'Edit'}</button>
                )}
                {/* An editor is of one version. When another is shown it starts again from that one,
                    so that what is saved was written against what the reader saw. */}
                {editing && mine && !gone && root.memeplex?.kind === 'collection' && (
                    <CollectionEdit
                        key={lastId ?? versionKey(root)}
                        api={api}
                        me={me}
                        publication={current}
                        continuing={elsewhere ? continuingEdit(kindIn(root.memeplex), root.memeplex?.grant, holderHost) : undefined}
                        onDone={(saved, changed) => {
                            setEditing(false);
                            if (changed && changed !== (root.head ?? root.did)) {
                                keepContinued(me.did, root.did!, changed);
                            }
                            if (saved) {
                                setEdited(versionKey(root));
                                load();
                            }
                        }}
                    />
                )}
                {editing && mine && !gone && root.memeplex?.kind !== 'collection' && (
                    <Edit
                        key={lastId ?? versionKey(root)}
                        api={api}
                        publication={current}
                        draftKey={`edit:${root.did}`}
                        version={lastId ?? versionKey(root)}
                        continuing={elsewhere ? continuingEdit(kindIn(root.memeplex), root.memeplex?.grant, holderHost) : undefined}
                        onDone={(saved, changed) => {
                            setEditing(false);
                            // Another object than the head is a continuation, made now or before, which is what the edit waits on.
                            if (changed && changed !== (root.head ?? root.did)) {
                                keepContinued(me.did, root.did!, changed);
                            }
                            if (saved) {
                                setEdited(versionKey(root));
                                load();
                            }
                        }}
                    />
                )}
            </div>
            {/* Below whichever version of the post is shown, at the head of the responses it filters. */}
            {(revisions.length > 1 || looking) && (
                <p className="muted only">
                    <label className="inline">
                        <input type="checkbox" checked={only} onChange={event => setOnly(event.target.checked)} />
                        Only responses to this version
                    </label>
                </p>
            )}
            {!gone && (
                <Respond
                    api={api}
                    me={me}
                    grants={grants}
                    target={root}
                    version={only ? (looking ?? latest) : undefined}
                    past={Boolean(looking)}
                    onBoosts={onBoosts && (version => onBoosts(version, looking && then && then !== 'no-revision'
                        ? asGone(then)
                        : asGone(current)))}
                    onRelated={onRelated && (() => onRelated(looking && then && then !== 'no-revision' ? asGone(then) : asGone(current)))}
                    onTags={setTags}
                    onUntag={setUntag}
                    tagging={looking ? undefined : tagging}
                    onTagged={done => {
                        setTagging(now => (now === done ? undefined : now));
                        backTo(`${done.passage.start}-${done.passage.end}`);
                    }}
                />
            )}
            {!looking && error && <p role="alert" className="error">{error}</p>}
            {replies === null && !error && <p className="muted">Loading replies…</p>}
            {listed.map(each => (
                <div
                    key={each.publication.did}
                    style={{ marginLeft: `${Math.min(each.depth, 6)}rem` }}
                    className={(marked && each.publication.did === marked) || focusedReplies.has(each.publication.did ?? '') ? 'marked' : undefined}
                    ref={marked && each.publication.did === marked ? toMarked : undefined}
                    data-focused={focusedReplies.has(each.publication.did ?? '') ? 'true' : undefined}
                    aria-current={focusedReplies.has(each.publication.did ?? '') ? 'true' : undefined}
                >
                    {/* An answer is to the version it names, which may not be the one shown. */}
                    {each.depth === 1 && typeof each.publication.memeplex?.targetVersion === 'string' && each.publication.memeplex.targetVersion !== (looking ?? latest) && (
                        <p className="muted note">
                            This answered {looking ? 'another' : 'an earlier'} version.{' '}
                            <button className="quiet" onClick={() => see(each.publication.memeplex?.targetVersion === latest ? null : String(each.publication.memeplex?.targetVersion))}>See that version</button>
                        </p>
                    )}
                    <Post
                        publication={taken.dids.has(each.publication.did ?? '')
                            ? { ...each.publication, state: 'withdrawn' }
                            : answers[each.publication.did ?? ''] ? pendingAs(each.publication, answers[each.publication.did ?? '']) : each.publication}
                        waiting={Boolean(answers[each.publication.did ?? ''])}
                        onOpen={open && each.publication.did ? () => open(each.publication) : undefined}
                        bare
                        quote={quoteOf(each.publication.did) ?? nestedQuote(each)}
                    />
                </div>
            ))}
            <div hidden={Boolean(looking)}>
                {waiting.filter(each => each.target === root.did && !shown.has(each.did)).map(each => (
                    <div key={each.did} className={focusedReplies.has(each.did) ? 'marked' : undefined} data-focused={focusedReplies.has(each.did) ? 'true' : undefined} aria-current={focusedReplies.has(each.did) ? 'true' : undefined}>
                        <Awaited entry={each} author={me.did} onDismiss={onDismiss} quote={quoteOf(each.did)} />
                    </div>
                ))}
                {may(me, 'memeplex:reply') && !gone && (
                    <div ref={composing}>
                        <Composer
                            label="Reply"
                            draftKey={`reply:${root.did}`}
                            context={quoting ? { quoting: { passage: quoting.passage, version: quoting.version, review: quoting.review } } : undefined}
                            onPublish={reply}
                            reviewing={root.memeplex?.kind === 'paper'}
                            quoting={quoting ? { exact: quoting.passage.exact, onRemove: () => setQuoting(null) } : undefined}
                            onTaken={fields => setQuoting(quotingIn(fields))}
                        />
                    </div>
                )}
            </div>
        </section>
    );
}

// A quote in a list of boosts. The indexer's list of boosts carries no labels, so
// the quote is read again with the labels of the labellers in effect, and is
// shown only once it is, so that one labelled spam or nsfw is collapsed.
function LabelledQuote({ api, me, publication, onOpen }: {
    api: Api; me: Me; publication: Publication; onOpen?: (publication: Publication) => void;
}) {
    const read = useContext(Publications);
    const [labelled, setLabelled] = useState<Publication | null | undefined>(undefined);
    // The user's own quote is shown as their pending edit leaves it, as their posts are everywhere.
    const [edit, setEdit] = useState<NonNullable<Publication['memeplex']> | undefined>(undefined);

    useEffect(() => {
        let current = true;

        (read ? read.now(publication.did!) : Promise.resolve(publication)).then(
            async found => {
                const mine = found?.memeplex && found.memeplex.author === me.did;
                const pending = mine ? awaited(found, await lastOf(api, me.did, found)) : undefined;

                if (current) {
                    setEdit(pending ?? undefined);
                    setLabelled(found?.memeplex ? found : null);
                }
            },
            () => { if (current) setLabelled(null); },
        );

        return () => { current = false; };
    }, [read, publication, api, me.did]);

    if (labelled === undefined) {
        return <p className="muted">Reading the quote.</p>;
    }
    if (labelled === null) {
        return <p className="muted">The quote <span className="mono" title={publication.did}>{short(publication.did!)}</span> cannot be shown.</p>;
    }

    return <Post publication={edit ? pendingAs(labelled, edit) : labelled} waiting={Boolean(edit)} onOpen={onOpen} under />;
}

// The boosts of one publication, newest first, under a card of the publication.
// The list is the one the count under the post counts: the indexer's boosts
// with the reader's pending ones, and only those of `version` where the count
// was of one version. A plain boost shows who boosted it and when. A quote has
// text of its own, and a click on it opens it.
function BoostList({ api, me, target, shown, version, onBack }: {
    api: Api; me: Me; target: Publication; version?: string; onBack: () => void;
    // The publication as the thread showed it when the list was opened from it.
    shown?: Publication;
}) {
    const open = useContext(Opens);
    const pending = useContext(Pendings);
    const withdrawn = useContext(Withdrawn);
    const [read, setRead] = useState<Responses | null>(null);
    const [error, setError] = useState('');
    const here = pending.all.filter(each => each.target === target.did);
    const all = read && withPending(read, here, me);
    const responses = all && version ? responsesAt(all, version) : all;
    // A pending boost has no anchoring time yet, so it is the newest.
    const time = (each: Publication) => each.versions[0]?.position?.time ?? '\uffff';
    // A quote the user withdrew is left out, as it is from the count.
    const boosts = responses
        ? responses.boosts.filter(each => !withdrawn.dids.has(each.did ?? '')).sort((a, b) => time(b).localeCompare(time(a)))
        : [];
    const waits = new Set(here.filter(each => each.boost && !each.withdrawn).map(each => each.did));
    // Opened by its address, the list has no thread to say what it showed. The
    // user's own publication is then shown as their pending edit leaves it.
    const [edit, setEdit] = useState<NonNullable<Publication['memeplex']> | undefined>(undefined);
    const own = !shown && target.memeplex?.author === me.did;

    useEffect(() => {
        let current = true;

        if (own) {
            lastOf(api, me.did, target).then(
                last => { if (current) setEdit(awaited(target, last) ?? undefined); },
                () => undefined,
            );
        }

        return () => { current = false; };
    }, [api, me.did, own, target]);

    useEffect(() => {
        let current = true;

        api.responses(target.did!).then(
            answer => { if (current) { setRead(answer); setError(''); } },
            failure => { if (current) setError(message(failure)); },
        );

        return () => { current = false; };
    }, [api, target.did]);

    return (
        <section className="boost-list">
            <button className="quiet" onClick={onBack}>Back</button>
            <h2>Boosts</h2>
            <div className="embed card"><Quoted publication={shown ?? (own && edit ? pendingAs(target, edit) : target)} /></div>
            {version && <p className="muted note">Only boosts of the version you were viewing.</p>}
            {error && <p role="alert" className="error">{error}</p>}
            {!responses && !error && <p className="muted">Loading…</p>}
            {responses && boosts.length === 0 && <p className="muted">No boosts yet.</p>}
            {boosts.map(each => {
                const object = each.memeplex!;

                return boosted(object)
                    ? (
                        <article key={each.did} className="post boost">
                            <p className="boosted" title={waits.has(each.did!) ? WAITS : undefined}>
                                <Identity did={object.author} />
                                <span>boosted</span>
                                <time title={anchoredWhen(each)}>{when(each)}</time>
                            </p>
                        </article>
                    )
                    // A quote post of the reader's that waits is not in the indexer yet, and is shown as it was written.
                    : waits.has(each.did!)
                        ? <Post key={each.did} publication={each} waiting under />
                        : <LabelledQuote key={each.did} api={api} me={me} publication={each} onOpen={open} />;
            })}
        </section>
    );
}

// The publications, by any author, that state a relation to one publication,
// newest first, under a card of the publication. Each shows what it states.
// They are read through the reader's feed, so its hidden authors are left out
// and its hiding labels collapse them, as anywhere else.
function RelatedList({ api, me, target, shown, onBack }: {
    api: Api; me: Me; target: Publication; onBack: () => void;
    // The publication as the thread showed it when the list was opened from it.
    shown?: Publication;
}) {
    const open = useContext(Opens);
    const withdrawn = useContext(Withdrawn).dids;
    const [list, setList] = useState<Publication[] | null>(null);
    // How many records the indexer has given, which is where the next page
    // starts: more than are listed where a later page repeats one.
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const [error, setError] = useState('');
    const [more, setMore] = useState(false);
    // The reader's own publications in the list are shown as their pending edits leave them.
    const edits = useOwnEdits(api, me.did, list, 0);
    // Opened by its address, the list has no thread to say what it showed. The
    // user's own publication is then shown as their pending edit leaves it.
    const [edit, setEdit] = useState<NonNullable<Publication['memeplex']> | undefined>(undefined);
    const own = !shown && target.memeplex?.author === me.did;

    useEffect(() => {
        let current = true;

        if (own) {
            lastOf(api, me.did, target).then(
                last => { if (current) setEdit(awaited(target, last) ?? undefined); },
                () => undefined,
            );
        }

        return () => { current = false; };
    }, [api, me.did, own, target]);

    // Counts the reads of the list from its start: a page read before the latest one is not added to it.
    const reads = useRef(0);

    useEffect(() => {
        const mine = reads.current += 1;
        const current = () => mine === reads.current;

        // What another feed listed is not shown, or paged on from, while this one is read.
        setMore(false);
        setList(null);
        setFetched(0);
        setTotal(0);
        setError('');
        api.relations(target.did!).then(
            answer => {
                if (current()) {
                    setList(answer.publications);
                    setFetched(answer.publications.length);
                    setTotal(answer.total);
                    setError('');
                }
            },
            failure => { if (current()) setError(message(failure)); },
        );

        return () => { reads.current += 1; };
    }, [api, target.did]);

    // A page read for an earlier `api`, whose feed may hide what this one does not, or for a list put away, is dropped.
    const later = async () => {
        const mine = reads.current;

        setMore(true);
        try {
            const page = await api.relations(target.did!, fetched);

            if (mine === reads.current) {
                setList(now => now && [...now, ...page.publications.filter(each => !now.some(had => had.did === each.did))]);
                setFetched(from => from + page.publications.length);
                setTotal(page.total);
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setError(message(failure));
            }
        }
        finally {
            if (mine === reads.current) {
                setMore(false);
            }
        }
    };

    // What the reader withdrew is left out, though the indexer lists it until that is anchored.
    const listed = list?.filter(each => !withdrawn.has(each.did ?? ''));

    return (
        <section className="related-list">
            <button className="quiet" onClick={onBack}>Back</button>
            <h2>Related</h2>
            <div className="embed card"><Quoted publication={shown ?? (own && edit ? pendingAs(target, edit) : target)} /></div>
            {error && <p role="alert" className="error">{error}</p>}
            {!list && !error && <p className="muted">Loading…</p>}
            {listed && listed.length === 0 && <p className="muted">Nothing states a relation to this yet.</p>}
            {listed?.map(each => (
                <Post
                    key={each.did}
                    publication={each.did && edits[each.did] ? pendingAs(each, edits[each.did]) : each}
                    waiting={Boolean(each.did && edits[each.did])}
                    onOpen={open && each.did ? () => open(each) : undefined}
                />
            ))}
            {list && fetched < total && <button className="quiet" disabled={more} onClick={later}>More</button>}
        </section>
    );
}

// Everything a signed-in reader sees and does. It is mounted for one session
// and unmounted at sign-out, so whatever a request of that session answers
// afterwards has nothing to change: the next reader starts with nothing of the
// last one's.
// What each list of an author's is called.
const HEADINGS: Record<Listing, string> = { posts: 'Posts', articles: 'Articles', papers: 'Papers', replies: 'Replies', feeds: 'Feeds', collections: 'Collections' };

// What the indexer's timeline is asked for to list posts, articles, papers or
// replies: the kinds, and for posts and articles whether they have a title.
// Posts are those without one, boosts and quote posts among them.
const kindsOf = (listing: Listing): [string[], boolean?] =>
    (listing === 'replies' ? [['reply']] : listing === 'papers' ? [['paper']] : [['post'], listing === 'articles']);

// The tabs of a timeline, each named with its count of new publications, if any.
const timelineTabs = (counts: Partial<Record<Tab, string>> = {}): [Tab, string][] =>
    TABS.map(tab => [tab, counts[tab] ? `${HEADINGS[tab]} (${counts[tab]})` : HEADINGS[tab]]);

// One of an author's published feeds, as their Feeds tab lists it: its title,
// which links to its page, and when it was published.
function FeedItem({ publication }: { publication: Publication }) {
    const title = typeof publication.memeplex?.title === 'string' ? publication.memeplex.title.trim() : '';

    return (
        <article className="card feed-item">
            <a className="own" href={pathOf({ published: publication.did! })}><MathLine text={title || 'Untitled feed'} /></a>{' '}
            {when(publication) && <span className="muted">{when(publication)}</span>}
        </article>
    );
}

// What the landing address tells a visitor before they sign in: what this is,
// and what publishing here takes. It is the pages' own text, and its only link
// is to the page on getting a wallet, followed within the pages. What the site
// features is read between the two.
function Introduction({ children }: { children?: ReactNode }) {
    return (
        <>
            <section className="card intro">
                <h2>What this is</h2>
                <p>
                    Memepool is a place to publish posts, articles and papers. Each one is published under its
                    author's own identity and anchored on a public blockchain, so anyone can check who wrote it and when.
                </p>
                <p>Reading needs nothing. A link to a post or an author opens it for anyone.</p>
                <p>Publishing needs an Archon wallet. The wallet holds your key and your identity; this site never holds either.</p>
            </section>
            {children}
            <section className="card intro">
                <h2>To publish here</h2>
                <ol>
                    <li>
                        <strong>Get a wallet.</strong> It is an app that keeps your identity and its key on your own
                        device. There is no email and no password, and this site never sees the key.
                        <p><a className="own" href={pathOf({ wallet: true })}>Get a wallet</a></p>
                    </li>
                    <li>
                        <strong>Sign in.</strong> Press the button below, then scan the code with your wallet or open
                        the link on this device.
                    </li>
                    <li>
                        <strong>Give this site permission to publish for you.</strong> You approve it in your wallet,
                        where you can limit it and take it back at any time.
                    </li>
                </ol>
                <p className="muted">Already have a wallet? Sign in below.</p>
            </section>
        </>
    );
}

// Where the project's releases are, with the wallets each carries.
const RELEASES = 'https://github.com/archetech/archon/releases/latest';

// The page on getting a wallet: the kinds there are and where to get each.
// The web wallet is one of them only where the site names one.
function WalletGuide() {
    const wallet = useContext(Wallet);

    return (
        <>
            <section className="card intro">
                <h2>Get an Archon wallet</h2>
                <p>
                    A wallet keeps your identity and its key on your own device. You make an identity in it once, and
                    use it to sign in here and anywhere else that takes an Archon identity. Any of the kinds
                    below works here.
                </p>
            </section>
            {wallet && (
                <section className="card intro">
                    <h3>In your browser</h3>
                    <p>Nothing to install. The wallet runs in a browser tab and keeps your identity in that browser, on this device.</p>
                    <p><ToWallet href={wallet}>Open the web wallet</ToWallet></p>
                </section>
            )}
            <section className="card intro">
                <h3>Browser extension</h3>
                <p>
                    For Chrome and other Chromium browsers. The wallet sits in your browser's toolbar and answers
                    sign-in links on its own.
                </p>
                <p><ToWallet href={RELEASES}>Download from the latest release</ToWallet></p>
                <p>
                    It is installed by hand: unzip the Chrome file into a folder you will keep, open your browser's
                    extensions page, turn on Developer mode and choose Load unpacked.
                </p>
                <p className="muted">The Firefox file is not signed, and Firefox loads it only until it restarts.</p>
            </section>
            <section className="card intro">
                <h3>Android app</h3>
                <p>For a phone. It scans a sign-in code with the camera.</p>
                <p><ToWallet href={RELEASES}>Download from the latest release</ToWallet></p>
                <p>It is installed by hand from the downloaded file, which your phone will ask you to allow.</p>
            </section>
            <section className="card intro">
                <h3>Once you have one</h3>
                <ol>
                    <li>Set a passphrase. It protects the wallet on this device.</li>
                    <li>Create an identity.</li>
                    <li>Come back here and sign in.</li>
                </ol>
                <p><a className="own" href={pathOf(null)}>Back to Memepool</a></p>
            </section>
        </>
    );
}

// Notifications: what other people did to the user's publications, from the
// indexer's activity endpoint.
//
// Seen state is kept by the Memepool service in the user's settings, as
// `{ seen: [did, time][], cutoff?: string }`. `time` is the block time of the
// entry's creation, which the indexer orders activity by. The newest
// SEEN_LIMIT entries are kept; when older ones are dropped, `cutoff` is the
// newest time among them, and anything at or before it counts as seen.
//
// Before that, the browser kept it under SEEN + the user's DID. That key is
// read once, when the user's first feed is made, and never written.
const SEEN = 'memepool.seen.';
const SEEN_LIMIT = 500;
// How long after the last change to the seen state it is written to the
// service. It is also written when the page is hidden or closed.
export const SEEN_WRITE_MS = 5000;
// The indexer's default page size for activity.
const ACTIVITY_PAGE = 50;
// How often the unread count is refetched while the tab is visible.
const ACTIVITY_POLL_MS = 2 * 60 * 1000;

const createdAt = (publication: Publication) => publication.versions[0]?.position?.time ?? '';
const timeOf = (time: string) => {
    const parsed = Date.parse(time);

    return Number.isNaN(parsed) ? -Infinity : parsed;
};

// Anything malformed is treated as nothing seen.
function seenIn(stored: string | null): Seen {
    try {
        const read = JSON.parse(stored ?? 'null');

        if (!read || typeof read !== 'object' || !Array.isArray(read.seen)) {
            return { seen: [] };
        }

        const seen = (read.seen as unknown[]).filter((each): each is [string, string] =>
            Array.isArray(each) && each.length === 2 && typeof each[0] === 'string' && typeof each[1] === 'string');

        return typeof read.cutoff === 'string' ? { seen, cutoff: read.cutoff } : { seen };
    }
    catch {
        return { seen: [] };
    }
}

// The seen state the browser kept under `key`, or nothing where it kept none.
function storedSeen(key: string): Seen | undefined {
    try {
        const stored = localStorage.getItem(key);

        return stored === null ? undefined : seenIn(stored);
    }
    catch {
        return undefined;
    }
}

// Adds seen entries to the seen state, keeping the newest SEEN_LIMIT: an entry
// already there keeps its time, and the later cutoff counts. The service
// merges what it is sent in the same way. Returns `current` itself when
// nothing changes.
function mergeSeen(current: Seen, added: Seen): Seen {
    const known = new Map(current.seen.map(([did], at) => [did, at]));
    const seen: [string, string][] = [...current.seen];
    let changed = false;

    for (const [did, time] of added.seen) {
        const at = known.get(did);

        if (at === undefined) {
            known.set(did, seen.length);
            seen.push([did, time]);
            changed = true;
        }
        // An entry seen again at a later time, such as a publication that
        // mentions the user again, keeps the later time.
        else if (timeOf(time) > timeOf(seen[at][1])) {
            seen[at] = [did, time];
            changed = true;
        }
    }

    const later = added.cutoff !== undefined && (current.cutoff === undefined || timeOf(added.cutoff) > timeOf(current.cutoff));
    let cutoff = later ? added.cutoff : current.cutoff;

    if (!changed && cutoff === current.cutoff) {
        return current;
    }
    let kept = seen;

    if (seen.length > SEEN_LIMIT) {
        const newestFirst = [...seen].sort((a, b) => timeOf(b[1]) - timeOf(a[1]));
        const dropped = newestFirst.slice(SEEN_LIMIT);
        const newestDropped = dropped.reduce((newest, [, time]) => (timeOf(time) > timeOf(newest) ? time : newest), dropped[0][1]);

        cutoff = cutoff !== undefined && timeOf(cutoff) >= timeOf(newestDropped) ? cutoff : newestDropped;
        kept = newestFirst.slice(0, SEEN_LIMIT);
    }

    return cutoff === undefined ? { seen: kept } : { seen: kept, cutoff };
}

// Two batches of seen state taken together.
const joinSeen = (one: Partial<SeenState>, other: Partial<SeenState>): Partial<SeenState> => ({
    ...(one.notifications || other.notifications ? { notifications: mergeSeen(one.notifications ?? { seen: [] }, other.notifications ?? { seen: [] }) } : {}),
    ...(one.timeline || other.timeline ? { timeline: mergeSeen(one.timeline ?? { seen: [] }, other.timeline ?? { seen: [] }) } : {}),
});

// When an entry happened: when it was created or, for an activity entry
// listed for a mention that began later, when the mention began.
const noticedAt = (entry: Publication) => entry.mentionedAt ?? createdAt(entry);

// Adds entries to the seen state, by the block time each happened at.
const addSeen = (current: Seen, entries: Publication[]): Seen =>
    mergeSeen(current, { seen: entries.filter(each => each.did).map(each => [each.did!, noticedAt(each)]) });

// Whether an entry has been seen, given the seen times of DIDs and the cutoff.
// An entry listed for a mention that began after its creation counts as seen
// only where it was seen at that time or later, since the publication may have
// been seen before it mentioned the user.
const isSeen = (seenAt: ReadonlyMap<string, string>, cutoff: string | undefined, entry: Publication) => {
    const stored = seenAt.get(entry.did ?? '');
    const at = noticedAt(entry);

    return (stored !== undefined && (entry.mentionedAt === undefined || timeOf(stored) >= timeOf(at)))
        || (cutoff !== undefined && at !== '' && timeOf(at) <= timeOf(cutoff));
};

type Happened = 'reviewed' | 'replied' | 'quoted' | 'boosted' | 'confirmed' | 'liked' | 'thumbs-up' | 'thumbs-down' | 'tagged' | 'listed' | 'mentioned';

// One line on the notifications page: a single entry, or several grouped
// reactions to one publication. `members` is newest first.
interface Notice {
    key: string;
    happened: Happened;
    // The user's publication the entry is about. A coauthor listing and a
    // mention have none: each is about the entry itself.
    target?: string;
    tag?: string;
    members: Publication[];
}

const GROUPED: ReadonlySet<Happened> = new Set(['boosted', 'liked', 'thumbs-up', 'thumbs-down', 'tagged']);

// What an activity entry is, from its memeplex fields, for the user `me`.
// Undefined for anything these pages do not show.
//
// A paper that lists the user is a coauthor listing, whether or not it also
// mentions them. Any other post, paper or reply that mentions the user is a
// mention: a reply or quote that mentions them may be one of something that
// is not theirs, so it is not called a reply to their post.
function happenedOf(entry: Publication, me: string): { happened: Happened; target?: string; tag?: string } | undefined {
    const object = entry.memeplex;
    const target = typeof object?.target === 'string' ? object.target : undefined;

    if (!object) {
        return undefined;
    }

    const listed = object.kind === 'paper' && Array.isArray(object.authors) && object.authors.includes(me);
    const mentioned = Array.isArray(object.mentions) && object.mentions.includes(me);

    if (mentioned && !listed && ['post', 'paper', 'reply'].includes(object.kind as string)) {
        return { happened: 'mentioned' };
    }
    if (object.kind === 'paper') {
        return { happened: 'listed' };
    }
    if (!target) {
        return undefined;
    }
    if (object.kind === 'reply') {
        return { happened: typeof object.verdict === 'string' && object.verdict.trim() ? 'reviewed' : 'replied', target };
    }
    if (object.kind === 'post') {
        return { happened: boosted(object) ? 'boosted' : 'quoted', target };
    }
    if (object.kind === 'tag' && typeof object.tag === 'string') {
        const tag = object.tag;

        if (tag === LIKE) {
            return { happened: 'liked', target };
        }
        if (tag === '👍' || tag === '👎') {
            return { happened: tag === '👍' ? 'thumbs-up' : 'thumbs-down', target };
        }

        return { happened: 'tagged', target, tag };
    }

    return undefined;
}

// Groups reactions and boosts by target, what happened and tag. A group sits
// at the position of its newest member; entries are given newest first.
function noticesOf(entries: Publication[], me: string): Notice[] {
    const notices: Notice[] = [];
    const groups = new Map<string, Notice>();

    for (const entry of entries) {
        const what = happenedOf(entry, me);

        if (!what || !entry.did) {
            continue;
        }
        // A coauthor tag is shown on its own, since it may turn out to be a
        // confirmation once its target is read (see NoticeItem).
        if (!GROUPED.has(what.happened) || what.tag === 'coauthor') {
            notices.push({ key: entry.did, ...what, members: [entry] });
            continue;
        }

        const key = `${what.happened} ${what.target} ${what.tag ?? ''}`;
        const group = groups.get(key);

        if (group) {
            group.members.push(entry);
        }
        else {
            const notice = { key, ...what, members: [entry] };

            groups.set(key, notice);
            notices.push(notice);
        }
    }

    return notices;
}

// The kinds of notification a user can leave out of the unread count, as
// `noticesOf` tells them apart. A coauthor tag is its own kind: it is usually a
// coauthor confirming a paper, which is known only once the paper is read.
// Ratings are not among them, since the pages show none.
const NOTICE_KINDS = [
    ['replied', 'Replies'],
    ['reviewed', 'Reviews'],
    ['quoted', 'Quotes'],
    ['boosted', 'Boosts'],
    ['liked', 'Likes'],
    ['thumbs-up', 'Thumbs up'],
    ['thumbs-down', 'Thumbs down'],
    ['tagged', 'Tags'],
    ['coauthor', 'Coauthor confirmations'],
    ['listed', 'Being listed as a coauthor'],
    ['mentioned', 'Mentions'],
] as const;

type NoticeKind = typeof NOTICE_KINDS[number][0];

const kindOf = (notice: Notice): NoticeKind => (notice.tag === 'coauthor' ? 'coauthor' : notice.happened as NoticeKind);

// The preference key that, set to false, leaves a kind out of the unread count.
const unreadKey = (kind: NoticeKind) => `unread.${kind}`;

// The kinds a user has left out of the unread count.
const quietKinds = (preferences: Preferences): ReadonlySet<NoticeKind> =>
    new Set(NOTICE_KINDS.map(([kind]) => kind).filter(kind => preferences[unreadKey(kind)] === false));

// The unread count for the header: grouped items on the first page with at
// least one unseen entry, of the kinds that count, or "50+" when the page is
// full and nothing on it has been seen. Where some kinds do not count, a full
// unseen page is counted by its notices of the kinds that do, with a "+".
function unreadCount(firstPage: Publication[], seen: Seen, me: string, quiet: ReadonlySet<NoticeKind> = new Set()): string {
    const dids = new Map(seen.seen);
    const unseen = (entry: Publication) => !isSeen(dids, seen.cutoff, entry);
    const counted = noticesOf(firstPage, me).filter(notice => !quiet.has(kindOf(notice)));
    const full = firstPage.length >= ACTIVITY_PAGE && firstPage.every(unseen);

    if (full && quiet.size === 0) {
        return `${ACTIVITY_PAGE}+`;
    }

    const count = counted.filter(notice => notice.members.some(unseen)).length;

    return count > 0 ? `${count}${full ? '+' : ''}` : '';
}

// The home timeline has its own seen state, with the same shape and limit as
// the notifications state. `time` is the block time the timeline is ordered
// by. The browser kept it under SEEN_TIMELINE + the user's DID before the
// service kept it.
const SEEN_TIMELINE = 'memepool.seen-timeline.';
// The indexer's default page size for the timeline.
const TIMELINE_PAGE = 50;

// The posts on the timeline's first page that the user had not seen, and the
// count shown in the Timeline heading.
interface Fresh {
    count: string;
    dids: ReadonlySet<string>;
}

const NOTHING_NEW: Fresh = { count: '', dids: new Set() };

// The posts by others on the timeline's first page that were not seen before.
// `full` says whether the indexer gave a full page. Nothing is new where no
// seen state was kept yet, which is the user's first visit.
function freshIn(before: Seen | null, reader: string, posts: Publication[], full: boolean): Fresh {
    if (!before) {
        return NOTHING_NEW;
    }

    const dids = new Map(before.seen);
    const others = posts.filter(each => each.memeplex?.author !== reader);
    const unseen = others.filter(each => !isSeen(dids, before.cutoff, each));

    if (unseen.length === 0) {
        return NOTHING_NEW;
    }

    return {
        count: full && unseen.length === others.length ? `${TIMELINE_PAGE}+` : String(unseen.length),
        dids: new Set(unseen.map(each => each.did!)),
    };
}

// One of the user's feeds as the page holds it: as the service lists it, and
// its document once read. `feed` is undefined until the document is read, and
// null where it could not be.
interface HeldFeed {
    did: string;
    title: string | null;
    version: string | null;
    feed?: FeedDocument | null;
    // The DIDs in its `includes`, transitively, that the service could not
    // apply when it last read the feed.
    unavailable?: string[];
    // Whether the feed is being published.
    publishing?: true;
}

interface Feeds {
    feeds: HeldFeed[];
    current: string | null;
}

// The listed feeds, with the documents already read kept.
const heldFrom = (list: FeedList, held: HeldFeed[] = []): Feeds => ({
    current: list.current,
    feeds: list.feeds.map(each => {
        const known = held.find(one => one.did === each.did);

        // A document that could not be read is read again.
        return known && known.version === each.version && known.feed !== null
            ? { ...each, feed: known.feed, ...(known.unavailable ? { unavailable: known.unavailable } : {}) }
            : { ...each };
    }),
});

// What the pages keep of a signed-in user, read before their pages are shown:
// their feeds, their seen state and their preferences at the service, and
// their drafts in this browser. `preferences` and `drafts` are undefined where
// they could not be read.
interface Kept {
    feeds: Feeds;
    seen: SeenState;
    preferences?: Preferences;
    drafts?: Record<string, DraftRecord>;
}

// Reads what the service keeps of the user. A user with no feeds yet is given
// their first, "Home", made from what this browser kept, and the seen state
// this browser kept is added to theirs at the service. After that the pages
// neither read nor write those keys, and leave them as they are.
async function keptFor(api: Api, reader: string, site: SiteDefaults): Promise<Kept> {
    let feeds = await api.feeds();
    // Read beside the rest. Where they cannot be read, the pages go on without them.
    const preferences = api.preferences().catch(() => undefined);
    const drafts = readDrafts(reader).catch(() => undefined);

    if (feeds.feeds.length > 0) {
        return { feeds: await withCurrent(api, feeds), seen: await api.seen(), preferences: await preferences, drafts: await drafts };
    }

    // The browser's seen state is added first: adding it again does nothing,
    // so where creating the feed then fails, the next load does both again.
    // The service refuses a list with an entry that is not a DID, so one bad
    // entry the browser kept is left out and does not stop the rest.
    const kept = (key: string): Seen | undefined => {
        const stored = storedSeen(key);

        return stored && { ...stored, seen: stored.seen.filter(([did]) => FEED_DID.test(did)) };
    };
    const notifications = kept(SEEN + reader);
    const timeline = kept(SEEN_TIMELINE + reader);
    const seen = notifications || timeline
        ? await api.addSeen({ ...(notifications ? { notifications } : {}), ...(timeline ? { timeline } : {}) })
        : undefined;
    const { did: made } = await api.createFeed(homeFeed(reader, site));

    feeds = await api.feeds();

    // Another browser of the user's that started at the same moment made a
    // feed too. The service lists feeds in the order it made them, so both
    // browsers keep the first, and the one that made a later feed deletes it.
    const first = feeds.feeds[0]?.did;

    if (first && first !== made && feeds.feeds.some(each => each.did === made)) {
        await api.deleteFeed(made).catch(() => undefined);
        feeds = { feeds: feeds.feeds.filter(each => each.did !== made), current: feeds.current === made ? first : feeds.current };
    }

    return { feeds: await withCurrent(api, feeds), seen: seen ?? await api.seen(), preferences: await preferences, drafts: await drafts };
}

// The listed feeds with the current one's document. Where it cannot be read
// now, it is read again when the page needs it.
async function withCurrent(api: Api, list: FeedList): Promise<Feeds> {
    const feeds = heldFrom(list);
    const at = list.current ? await api.feed(list.current).catch(() => undefined) : undefined;

    return at
        ? {
            ...feeds,
            feeds: feeds.feeds.map(each => (each.did === list.current
                ? { ...each, feed: at.feed, version: at.version, ...(at.unavailable ? { unavailable: at.unavailable } : {}) }
                : each)),
        }
        : feeds;
}

// The seen state for notifications and for the timeline. Changes are shown at
// once and sent to the service together, SEEN_WRITE_MS after the last one, or
// when the page is hidden or closed. With nothing kept at the service (a
// visitor), nothing is sent.
function useSeen(api: Api, kept: SeenState | undefined, reader: string) {
    const [notifications, setNotifications] = useState<Seen>(kept?.notifications ?? { seen: [] });
    const notified = useRef(notifications);
    // Null until there is any timeline seen state, so that the user's first
    // visit marks nothing new.
    const timeline = useRef<Seen | null>(kept && (kept.timeline.seen.length > 0 || kept.timeline.cutoff) ? kept.timeline : null);
    const unsent = useRef<Partial<SeenState>>({});
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const sending = Boolean(kept);

    // Takes what the service has into what the page shows.
    const take = useCallback((stored: SeenState) => {
        notified.current = mergeSeen(notified.current, stored.notifications);
        setNotifications(notified.current);
        if (timeline.current || stored.timeline.seen.length > 0 || stored.timeline.cutoff) {
            timeline.current = mergeSeen(timeline.current ?? { seen: [] }, stored.timeline);
        }
    }, []);

    // The batches sent and not yet answered. One is dropped only when the
    // service has answered it, so a send as the page closes includes them:
    // a request still running then may be cancelled. Sending a batch twice
    // changes nothing, since the service merges what it is sent.
    const inFlight = useRef(new Map<Partial<SeenState>, Promise<void>>());

    const send = useCallback((leaving = false) => {
        clearTimeout(timer.current);
        timer.current = undefined;

        const added = leaving ? [...inFlight.current.keys()].reduce(joinSeen, unsent.current) : unsent.current;

        if (!added.notifications && !added.timeline) {
            return Promise.all(inFlight.current.values()).then(() => undefined);
        }
        unsent.current = {};

        const sent = api.addSeen(added, leaving).then(take, () => {
            // Sent again with what is added next.
            unsent.current = joinSeen(added, unsent.current);
        }).finally(() => inFlight.current.delete(added));

        inFlight.current.set(added, sent);

        // Waits for every batch sent so far.
        return Promise.all(inFlight.current.values()).then(() => undefined);
    }, [api, take]);

    const queue = useCallback((list: keyof SeenState, entries: Publication[]) => {
        if (!sending) {
            return;
        }
        unsent.current = { ...unsent.current, [list]: addSeen(unsent.current[list] ?? { seen: [] }, entries) };
        clearTimeout(timer.current);
        timer.current = setTimeout(() => send(), SEEN_WRITE_MS);
    }, [sending, send]);

    useEffect(() => {
        const hidden = () => {
            if (document.visibilityState === 'hidden') {
                send(true);
            }
        };
        const leaving = () => send(true);

        document.addEventListener('visibilitychange', hidden);
        window.addEventListener('pagehide', leaving);

        return () => {
            document.removeEventListener('visibilitychange', hidden);
            window.removeEventListener('pagehide', leaving);
            send(true);
        };
    }, [send]);

    // Marks notifications seen.
    const markNotifications = useCallback((entries: Publication[]) => {
        const next = addSeen(notified.current, entries);

        if (next !== notified.current) {
            notified.current = next;
            setNotifications(next);
            queue('notifications', entries);
        }
    }, [queue]);

    // Marks timeline posts seen, and gives those by others that were not seen
    // before. `first` says that the page was read on the user's first visit,
    // which another tab's page may have been marked seen since.
    const seeTimeline = useCallback((posts: Publication[], full: boolean, first = false): Fresh => {
        const before = first ? null : timeline.current;
        const next = addSeen(timeline.current ?? { seen: [] }, posts);

        if (next !== timeline.current) {
            timeline.current = next;
            queue('timeline', posts);
        }

        return freshIn(before, reader, posts, full);
    }, [queue, reader]);

    // Whether no timeline seen state is kept yet, which is the user's first visit.
    const firstVisit = useCallback(() => timeline.current === null, []);

    // The posts by others on the first page of a timeline tab that is not
    // shown and were not seen before, for the count on its tab. The tabs share
    // one seen state, since it is kept by DID. Nothing is marked seen, except
    // on the user's first visit (`first`, asked when the page was read), when
    // the page is marked seen as the tab shown is and nothing is new.
    const seeAside = useCallback((posts: Publication[], full: boolean, first: boolean): Fresh => {
        if (!first) {
            return freshIn(timeline.current, reader, posts, full);
        }

        const next = addSeen(timeline.current ?? { seen: [] }, posts);

        if (next !== timeline.current) {
            timeline.current = next;
            queue('timeline', posts);
        }

        return NOTHING_NEW;
    }, [queue, reader]);

    // Reads the seen state again, as another browser of the user's may have added to it.
    const refresh = useCallback(async () => {
        if (sending) {
            take(await api.seen());
        }
    }, [api, sending, take]);

    // Sends what has not been sent, and waits for the answer.
    const flush = useCallback(() => send(), [send]);

    return { notifications, markNotifications, seeTimeline, firstVisit, seeAside, refresh, flush };
}

const SNIPPET = 80;

// A publication named in plain text: its title, or the start of its text.
const snippetOf = (publication: Publication | undefined): string | undefined => {
    const object = publication?.state === 'published' ? publication.memeplex : undefined;
    const title = typeof object?.title === 'string' ? object.title.trim() : '';
    const words = (title || (typeof object?.text === 'string' ? object.text : '')).replace(/\s+/g, ' ').trim();

    if (!words) {
        return undefined;
    }

    return [...words].length > SNIPPET ? `${[...words].slice(0, SNIPPET).join('').trimEnd()}…` : words;
};

// The user's publication a notice is about, as the indexer has it, and the
// name it is shown by: its title or the start of its text, taken from an edit
// of the user's that waits to be anchored where there is one.
interface Target {
    publication?: Publication;
    name?: string;
}

function TargetName({ read }: { read: Promise<Target> }) {
    const [found, setFound] = useState<{ read: Promise<Target>; name?: string } | undefined>(undefined);

    useEffect(() => {
        let current = true;

        read.then(
            target => { if (current) setFound({ read, name: target.name }); },
            () => { if (current) setFound({ read }); },
        );

        return () => { current = false; };
    }, [read]);

    const name = found?.read === read ? found.name : undefined;

    return name ? <q className="target">{name}</q> : <span className="target">your post</span>;
}

// Who did it: one identity, two joined by "and", or the newest and how many others.
function Who({ members }: { members: Publication[] }) {
    const authors = [...new Set(members.map(each => each.memeplex!.author))];

    return (
        <>
            <Identity did={authors[0]} />
            {authors.length === 2 && <> and <Identity did={authors[1]} /></>}
            {authors.length > 2 && <> and {authors.length - 1} others</>}
        </>
    );
}

function NoticeItem({ notice, unread, targetOf }: {
    notice: Notice; unread: boolean; targetOf: (did: string) => Promise<Target>;
}) {
    const onOpen = useContext(Opens);
    const gone = useContext(Goings);
    const withdrawn = useContext(Withdrawn);
    const { me: reader } = useContext(Blocks);
    const [unopened, setUnopened] = useState(false);
    const newest = notice.members[0];
    const object = newest.memeplex!;
    // Replies, reviews, quotes, coauthor listings and mentions open the entry
    // itself; reactions, boosts and coauthor confirmations open the user's
    // publication.
    const opensEntry = ['reviewed', 'replied', 'quoted', 'listed', 'mentioned'].includes(notice.happened);
    // A reply or a review, or a reply that mentions the user, is opened in
    // its thread, at the reply.
    const inThread = notice.happened === 'reviewed' || notice.happened === 'replied' || (notice.happened === 'mentioned' && object.kind === 'reply');
    const opensDid = opensEntry || !notice.target ? newest.did! : notice.target;
    const target = notice.target ? <TargetName read={targetOf(notice.target)} /> : null;
    // A coauthor tag is a confirmation only on the user's paper that lists
    // the tagger in its authors. Until the paper is read it is an ordinary tag.
    const [confirmed, setConfirmed] = useState(false);

    useEffect(() => {
        let current = true;

        if (notice.tag === 'coauthor' && notice.target) {
            targetOf(notice.target).then(({ publication }) => {
                const paper = publication?.state === 'published' ? publication.memeplex : undefined;
                const listed = paper?.kind === 'paper' && Array.isArray(paper.authors) && paper.authors.includes(newest.memeplex!.author);

                if (current) {
                    setConfirmed(listed);
                }
            });
        }

        return () => { current = false; };
    }, [notice.tag, notice.target, targetOf, newest]);

    const open = async () => {
        setUnopened(false);
        if (opensEntry) {
            onOpen?.(newest, inThread);
            return;
        }

        const from = gone();
        const found = (await targetOf(opensDid)).publication;

        if (gone() !== from) {
            return;
        }
        // A post the user has withdrawn is not opened, though the indexer shows it until the withdrawal is anchored.
        if (found?.state === 'published' && found.memeplex && !withdrawn.dids.has(opensDid)) {
            onOpen?.(found);
        }
        else {
            setUnopened(true);
        }
    };

    const sentence = {
        reviewed: <>reviewed {target}</>,
        replied: <>replied to {target}</>,
        quoted: <>quoted {target}</>,
        boosted: <>boosted {target}</>,
        confirmed: <>confirmed they are a coauthor of {target}</>,
        liked: <>liked {target}</>,
        'thumbs-up': <>gave {target} a thumbs up</>,
        'thumbs-down': <>gave {target} a thumbs down</>,
        tagged: <>tagged {target} <span className="tag">{notice.tag}</span></>,
        // A paper labelled spam or nsfw is not quoted.
        listed: <>listed you as a coauthor of <q className="target">{(collapsingLabels(newest, reader).length === 0 && snippetOf(newest)) || 'a paper'}</q></>,
        mentioned: <>mentioned you</>,
    }[confirmed ? 'confirmed' : notice.happened];
    const hasText = ['reviewed', 'replied', 'quoted', 'mentioned'].includes(notice.happened);

    return (
        <article
            className={['post', 'notice', 'opens', ...(unread ? ['unread'] : [])].join(' ')}
            onClick={event => { if (onItself(event)) { open(); } }}
        >
            <header>
                <p className="happened">
                    {unread && <span className="new">New</span>}
                    <Who members={notice.members} />
                    <span>{sentence}</span>
                </p>
                {!opensEntry && withdrawn.dids.has(opensDid)
                    ? <time title={anchoredWhen(newest)}>{noticedWhen(newest)}</time>
                    : (
                        <a
                            className="when"
                            href={pathOf({ publication: opensDid })}
                            title="Link to this"
                            onClick={inThread ? event => { if (plainClick(event)) { event.preventDefault(); event.stopPropagation(); open(); } } : undefined}
                        >
                            <time title={anchoredWhen(newest)}>{noticedWhen(newest)}</time>
                        </a>
                    )}
            </header>
            {hasText && <Collapsed publication={newest} what={whatIs(object)}><div className="excerpt"><Body object={object} preview={newest.preview} embeds={false} /></div></Collapsed>}
            {unopened && <p role="alert" className="error">This can't be opened. It may have been withdrawn.</p>}
        </article>
    );
}

// The notifications page. Each load of the first page or of an older page
// marks what it shows as seen (`onShown`); entries that were unseen before
// that keep an "unread" marker until the user leaves the page.
// The publications the user saved, newest saved first, each read as it is now
// through the user's feed. Only the user is shown what they saved.
function SavedPage({ api, me, saving, onOpen }: { api: Api; me: Me; saving: Saving; onOpen: (publication: Publication, inThread?: boolean) => void }) {
    const [shown, setShown] = useState(SAVED_PAGE);
    const { saved } = saving;

    return (
        <section className="saved">
            <h2>Saved</h2>
            {saved === undefined ? <p className="muted">Reading what you saved.</p>
                : saved === null ? <p className="error">What you saved could not be read. Reload the page to try again.</p>
                    : saved.length === 0 ? <p className="muted">Nothing saved. Press the bookmark, Save for later, under a publication to read it later. Only you can see what you saved.</p>
                        : (
                            <>
                                {saved.slice(0, shown).map(each => <SavedItem key={each.did} api={api} me={me} did={each.did} saving={saving} onOpen={onOpen} />)}
                                {saved.length > shown && <button className="quiet" onClick={() => setShown(count => count + SAVED_PAGE)}>Show more</button>}
                            </>
                        )}
        </section>
    );
}

// One saved publication. One that cannot be shown now, because it was
// withdrawn, by the user too where that waits, or the feed or the site hides
// it, says so and can be removed. The user's own is shown as their pending
// edit leaves it, as everywhere.
function SavedItem({ api, me, did, saving, onOpen }: { api: Api; me: Me; did: string; saving: Saving; onOpen: (publication: Publication, inThread?: boolean) => void }) {
    const read = useContext(Publications);
    const taken = useContext(Withdrawn).dids;
    const [found, setFound] = useState<Publication | null | undefined>(undefined);
    const [edit, setEdit] = useState<NonNullable<Publication['memeplex']> | undefined>(undefined);
    const [said, setSaid] = useState('');
    const rows = useContext(Rows);

    // The row's counts are read with those of the other saved publications,
    // before the publication is. Once the row is shown, it reads them itself.
    const rowsApi = rows?.api;
    const rowShown = useRef(false);
    // A read ahead that the row has yet to take, which is given back where the row will not be shown.
    const reserved = useRef<{ api: Api; did: string } | null>(null);
    const release = () => {
        reserved.current?.api.unlisted(reserved.current.did);
        reserved.current = null;
    };

    rowShown.current = Boolean(found);
    useEffect(() => {
        if (rowsApi && !rowShown.current) {
            rowsApi.listedResponses(did, true).catch(() => undefined);
            reserved.current = { api: rowsApi, did };
        }

        return release;
    }, [rowsApi, did]);
    // The row takes what was read ahead, or, where none is shown, that is given back.
    useEffect(() => {
        if (found) {
            reserved.current = null;
        }
        else if (found === null) {
            release();
        }
    });

    useEffect(() => {
        let current = true;

        (read ? read.now(did) : Promise.resolve(undefined)).then(
            async publication => {
                const shown = publication?.memeplex && publication.state !== 'withdrawn' ? publication : null;
                const pending = shown && shown.memeplex!.author === me.did ? awaited(shown, await lastOf(api, me.did, shown)) : undefined;

                if (current) {
                    setEdit(pending ?? undefined);
                    setFound(shown);
                }
            },
            () => { if (current) setFound(null); },
        );

        return () => { current = false; };
    }, [read, did, api, me.did]);

    if (found && taken.has(did)) {
        return (
            <article className="post muted">
                Withdrawn.{' '}
                <button className="quiet" onClick={async () => setSaid((await saving.save(did, false)) || '')}>Remove</button>
                {said && <span className="error" role="alert"> {said}</span>}
            </article>
        );
    }
    if (found === undefined) {
        return <p className="muted">Reading <span className="mono" title={did}>{short(did)}</span>.</p>;
    }
    if (found === null) {
        return (
            <article className="post muted">
                <span className="mono" title={did}>{short(did)}</span> cannot be shown: it may have been withdrawn, or its author is blocked.{' '}
                <button className="quiet" onClick={async () => setSaid((await saving.save(did, false)) || '')}>Remove</button>
                {said && <span className="error" role="alert"> {said}</span>}
            </article>
        );
    }

    // A saved reply is opened in its thread, at the reply, as a listed one is.
    return (
        <Post
            publication={edit ? pendingAs(found, edit) : found}
            waiting={Boolean(edit)}
            answers
            onOpen={opened => onOpen(opened, opened.did === found.did)}
        />
    );
}

function Notifications({ api, me, seen, onShown }: {
    api: Api; me: Me; seen: Seen; onShown: (entries: Publication[], first: boolean) => void;
}) {
    const read = useContext(Publications);
    const [entries, setEntries] = useState<Publication[] | null>(null);
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const [unread, setUnread] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState('');
    const latestSeen = useRef(seen);
    const loads = useRef(0);
    // Reads of the user's publications, one per DID for as long as this list is loaded.
    const targets = useRef(new Map<string, Promise<Target>>());

    latestSeen.current = seen;

    const targetOf = useCallback((did: string) => {
        let found = targets.current.get(did);

        if (!found) {
            found = (async () => {
                const publication = await read?.now(did).catch(() => undefined);

                if (publication?.state !== 'published' || !publication.memeplex) {
                    return { publication };
                }

                const edit = awaited(publication, await lastOf(api, me.did, publication));

                return { publication, name: snippetOf(pendingAs(publication, edit ?? publication.memeplex)) };
            })();
            targets.current.set(did, found);
        }

        return found;
    }, [api, me.did, read]);

    const load = useCallback(async (older?: { shown: Publication[]; from: number }) => {
        const mine = loads.current += 1;

        try {
            const page = await api.activity(me.did, older?.from ?? 0);

            if (mine !== loads.current) {
                return;
            }

            const { seen: stored, cutoff } = latestSeen.current;
            const dids = new Map(stored);
            const known = new Set(older?.shown.map(each => each.did));

            setUnread(had => new Set([...had, ...page.publications.filter(each => !isSeen(dids, cutoff, each)).map(each => each.did!)]));
            setEntries([...older?.shown ?? [], ...page.publications.filter(each => !known.has(each.did))]);
            setFetched((older?.from ?? 0) + page.publications.length);
            setTotal(page.total);
            setError('');
            onShown(page.publications, !older);
        }
        catch (failure) {
            if (mine === loads.current) {
                setError(message(failure));
            }
        }
    }, [api, me.did, onShown]);

    useEffect(() => {
        load();

        return () => { loads.current += 1; };
    }, [load]);

    const notices = useMemo(() => noticesOf(entries ?? [], me.did), [entries, me.did]);

    return (
        <section>
            <h2>Notifications</h2>
            {error && <p role="alert" className="error">{error}</p>}
            {entries === null && !error && <p className="muted">Loading…</p>}
            {entries !== null && notices.length === 0 && <p className="muted">No notifications yet.</p>}
            {notices.map(notice => (
                <NoticeItem key={notice.key} notice={notice} unread={notice.members.some(each => unread.has(each.did!))} targetOf={targetOf} />
            ))}
            {entries && fetched < total && (
                <button className="quiet" onClick={() => load({ shown: entries, from: fetched })}>Older</button>
            )}
        </section>
    );
}

// The user's feeds as the page shows them, and the ways to change them.
//
// Two rules keep what is shown in step with the service:
// - Everything that talks to the service runs in one queue, one at a time:
//   each write, each listing, and each read of a feed's document (`readFeed`
//   is the only reader). So no answer is applied after a later write's.
// - An edit, a choice of feed and a delete are shown at once, as an overlay
//   applied to whatever the service last gave, until their write finishes.
//   A write that succeeds applies its result to the latest state the service
//   gave. A new feed is shown once the service has made it, since only then
//   has it a DID.
//
// A change to a feed's document is a function applied to the document, not
// the document itself. It is written as applied to the version the service
// last had, and named with that version. Where another browser changed the
// feed in between, the service refuses the write and gives its version; the
// change is applied to that and written once more. Where that fails too, or
// the write fails some other way, the user is told, and the feed is shown as
// the service has it.
//
// `revision` counts the failed writes, after which the feeds are shown as the
// service has them, so that what is read through a feed is read again. A
// successful write, here or elsewhere, gives the feed a new version, which
// does the same.
interface FeedControl {
    list: Feeds['feeds'];
    current: string | null;
    doc?: FeedDocument;
    revision: number;
    error: string;
    change: (did: string, changing: (doc: FeedDocument) => FeedDocument) => void;
    choose: (did: string) => void;
    create: (doc: FeedDocument) => Promise<string | undefined>;
    remove: (did: string) => void;
    // Publishes a feed, or publishes it again, with the lists the user
    // confirmed, and gives the DID it is published as, the lists as they are
    // now where they are not those, or why it was not published.
    publish: (did: string, lists: FeedLists) => Promise<{ did: string } | { changed: FeedLists } | { error: string }>;
    // Withdraws a feed's published feed, and gives why it was not withdrawn, if it was not.
    withdraw: (did: string) => Promise<string | undefined>;
    // Reads a feed's document, where it has not been read.
    load: (did: string) => void;
    // Reads the list, the current feed and its document again.
    refresh: () => void;
    // Waits for every write made so far.
    flush: () => Promise<void>;
}

type Change = (doc: FeedDocument) => FeedDocument;
// An action of the user's as it changes the feeds shown.
type Overlay = (feeds: Feeds) => Feeds;

function useFeeds(api: Api, kept: Feeds | undefined): FeedControl {
    // The feeds as the service last gave them. Only work run in `queue`
    // changes it, so an answer from the service is never applied after a
    // later write's.
    const latest = useRef<Feeds>(kept ?? { feeds: [], current: null });
    // The user's actions that are shown before the service has them, in the
    // order they were taken. Each is applied again to whatever the service
    // gives until its write has finished.
    const pendings = useRef<Overlay[]>([]);
    const [, setShown] = useState(0);
    const [revision, setRevision] = useState(0);
    const [error, setError] = useState('');
    const queue = useRef<Promise<void>>(Promise.resolve());

    const rerender = useCallback(() => setShown(count => count + 1), []);
    // What the page shows: the service's feeds with the pending actions applied.
    const view = useCallback(() => pendings.current.reduce((now, overlay) => overlay(now), latest.current), []);
    const show = useCallback((next: Feeds) => {
        latest.current = next;
        rerender();
    }, [rerender]);
    // `unavailable` is kept from before where the service did not say.
    const stored = useCallback((did: string, feed: FeedDocument | null | undefined, version: string | null, unavailable?: string[]) => {
        const now = latest.current;

        show({
            ...now,
            feeds: now.feeds.map(each => (each.did === did
                ? { did, title: feed?.title ?? each.title, version, feed, ...(unavailable ?? each.unavailable ? { unavailable: unavailable ?? each.unavailable } : {}) }
                : each)),
        });
    }, [show]);
    // Shows an action until `done` settles.
    const pending = useCallback(<T,>(overlay: Overlay, done: Promise<T>) => {
        pendings.current = [...pendings.current, overlay];
        rerender();
        done.finally(() => {
            pendings.current = pendings.current.filter(each => each !== overlay);
            rerender();
        });

        return done;
    }, [rerender]);

    // Reads a feed's document where it is not held, or could not be read
    // before. Run only in `queue`.
    const readFeed = useCallback(async (did: string) => {
        const at = latest.current.feeds.find(each => each.did === did);

        if (!at || at.feed) {
            return;
        }
        try {
            const read = await api.feed(did);

            stored(did, read.feed, read.version, read.unavailable);
        }
        catch {
            stored(did, null, at.version);
        }
    }, [api, stored]);

    // Lists the feeds again. A document whose version is unchanged is kept;
    // the current feed's is read again where it changed. Run only in `queue`.
    const relist = useCallback(async () => {
        show(heldFrom(await api.feeds(), latest.current.feeds));

        const current = view().current;

        if (current) {
            await readFeed(current);
        }
    }, [api, show, view, readFeed]);

    // Each work's place in the order it was queued, and the last place given
    // out when a work last failed.
    const queued = useRef(0);
    const failedAt = useRef(0);
    const write = useCallback(<T,>(work: () => Promise<T>): Promise<T | undefined> => {
        const place = ++queued.current;
        const run = queue.current.then(work);

        // A work that answers `false` wrote nothing, and is not taken as a write.
        queue.current = run.then(
            done => {
                if (done === false) {
                    return;
                }
                // A work queued before the failure does not clear its
                // message: the change that failed is still unsaved.
                if (place > failedAt.current) {
                    setError('');
                }
            },
            async failure => {
                failedAt.current = queued.current;
                setError(`Your change to your feeds was not saved: ${message(failure)}`);
                if (failure instanceof FeedConflict) {
                    setRevision(count => count + 1);
                    return;
                }
                // A document whose version is unchanged is kept; another is
                // read again before the next work is taken.
                try {
                    await relist();
                }
                catch {
                    // What is shown stays until the next change.
                }
                setRevision(count => count + 1);
            },
        );

        return run.catch(() => undefined);
    }, [relist]);

    // The one way a feed's document is read: in `queue`, once at a time.
    const loading = useRef(new Set<string>());
    const load = useCallback((did: string) => {
        if (loading.current.has(did)) {
            return;
        }
        loading.current.add(did);
        write(async () => {
            await readFeed(did);

            return false;
        }).finally(() => loading.current.delete(did));
    }, [readFeed, write]);

    const shown = view();
    // The documents of the current feed and of the feeds it includes are read
    // whenever they are not held: what the pages show as blocked comes from all
    // of them.
    const currentFeed = shown.feeds.find(each => each.did === shown.current);
    const unread = (currentFeed ? [currentFeed, ...includedBy(shown.feeds, currentFeed.did)] : [])
        .filter(each => each.feed === undefined).map(each => each.did).join(' ');

    useEffect(() => {
        for (const did of unread ? unread.split(' ') : []) {
            load(did);
        }
    }, [unread, load]);

    const change = useCallback((did: string, changing: Change) => {
        if (!view().feeds.find(each => each.did === did)?.feed) {
            return;
        }
        pending(now => ({ ...now, feeds: now.feeds.map(each => (each.did === did && each.feed ? { ...each, feed: changing(each.feed) } : each)) }), write(async () => {
            // A document dropped since the change was made is read again first.
            await readFeed(did);

            const at = latest.current.feeds.find(each => each.did === did);

            if (!at) {
                throw new Error('the feed is no longer yours');
            }
            if (!at.feed) {
                throw new Error('the feed could not be read');
            }

            let next = changing(at.feed);

            if (next === at.feed) {
                return false;
            }

            let version: string | null;

            try {
                version = await api.saveFeed(did, next, at.version) ?? null;
            }
            catch (failure) {
                if (!(failure instanceof FeedConflict)) {
                    throw failure;
                }
                // Changed elsewhere: this change is made again, to the feed as it is now.
                stored(did, failure.feed, failure.version);
                next = changing(failure.feed);
                if (next === failure.feed) {
                    return false;
                }
                try {
                    version = await api.saveFeed(did, next, failure.version) ?? null;
                }
                catch (again) {
                    if (again instanceof FeedConflict) {
                        stored(did, again.feed, again.version);
                    }
                    throw again;
                }
            }
            stored(did, next, version);

            return true;
        }));
    }, [api, pending, readFeed, stored, view, write]);

    // Shown current at once; made current in what the service gave when the
    // service has it.
    const choose = useCallback((did: string) => {
        const now = view();

        if (now.current === did || !now.feeds.some(each => each.did === did)) {
            return;
        }

        const chosen = (state: Feeds): Feeds => (state.feeds.some(each => each.did === did) ? { ...state, current: did } : state);

        pending(chosen, write(async () => {
            await api.chooseFeed(did);
            show(chosen(latest.current));
        }));
    }, [api, pending, show, view, write]);

    // A new feed is shown once the service has made it, since only then has it a DID.
    const create = useCallback((doc: FeedDocument) => write(async () => {
        const { did, version } = await api.createFeed(doc);
        const now = latest.current;

        show({ ...now, feeds: [...now.feeds, { did, title: doc.title, feed: doc, version: version ?? null }], current: now.current ?? did });

        return did;
    }), [api, show, write]);

    // Takes up what another browser changed: the list, the current feed and
    // its document. It waits for the changes this page has queued.
    const refresh = useCallback(() => {
        write(async () => {
            await relist().catch(() => undefined);

            return false;
        });
    }, [relist, write]);

    const flush = useCallback(() => queue.current, []);

    // The last feed is not deleted. Where the current feed is, the first left
    // becomes current, as at the service.
    const remove = useCallback((did: string) => {
        const now = view();

        if (!now.feeds.some(each => each.did === did) || now.feeds.length === 1) {
            return;
        }

        const removed = (state: Feeds): Feeds => {
            const left = state.feeds.filter(each => each.did !== did);

            return left.length === state.feeds.length || left.length === 0
                ? state
                : { feeds: left, current: state.current === did ? left[0].did : state.current };
        };

        const work = write(async () => {
            await api.deleteFeed(did);
            show(removed(latest.current));
            // Another feed may have included this one, and what was read
            // through it while the service still had this one is read again.
            setRevision(count => count + 1);
        });

        // The service refuses to delete a published feed, so one is not shown
        // as deleted before it answers.
        if (!now.feeds.find(each => each.did === did)?.feed?.published) {
            pending(removed, work);
        }
    }, [api, pending, show, view, write]);

    // Shown as being published until the service answers. A refusal is the
    // page's to show, and is not taken as a failed write.
    const publish = useCallback(async (did: string, lists: FeedLists) => {
        let refused: string | FeedLists = 'the service did not answer';
        const publishing = (state: Feeds): Feeds => ({ ...state, feeds: state.feeds.map(each => (each.did === did ? { ...each, publishing: true as const } : each)) });
        const published = await pending(publishing, write(async () => {
            try {
                const done = await api.publishFeed(did, lists);

                stored(did, done.feed, done.version);

                return done.did;
            }
            catch (failure) {
                refused = failure instanceof FeedChanged ? failure.lists : message(failure);

                return false;
            }
        }));

        if (typeof published === 'string') {
            return { did: published };
        }

        return typeof refused === 'string' ? { error: refused } : { changed: refused };
    }, [api, pending, stored, write]);

    // Shown as withdrawn at once, and as published again where the service refuses.
    const withdraw = useCallback(async (did: string) => {
        let refused: string | undefined = 'the service did not answer';
        const withdrawn = (state: Feeds): Feeds => ({
            ...state,
            feeds: state.feeds.map(each => {
                if (each.did !== did || !each.feed) {
                    return each;
                }

                const { published: _published, ...rest } = each.feed;

                void _published;

                return { ...each, feed: rest };
            }),
        });

        await pending(withdrawn, write(async () => {
            try {
                const done = await api.withdrawFeed(did);

                stored(did, done.feed, done.version);
                refused = undefined;

                return true;
            }
            catch (failure) {
                refused = message(failure);

                return false;
            }
        }));

        return refused;
    }, [api, pending, stored, write]);

    return {
        list: shown.feeds,
        current: shown.current,
        doc: currentFeed?.feed ?? undefined,
        revision,
        error,
        change,
        choose,
        create,
        remove,
        publish,
        withdraw,
        load,
        refresh,
        flush,
    };
}

const titleOf = (held: { title: string | null; feed?: FeedDocument | null } | undefined) => (held?.feed?.title ?? held?.title)?.trim() || 'Untitled feed';

// The feeds that a feed includes, transitively, each once and in the order the
// service reads them. An included DID that is not one of the user's feeds is
// left out, and a feed whose document is not held adds nothing further.
function includedBy(list: HeldFeed[], did: string): HeldFeed[] {
    const reached = new Set([did]);
    const found: HeldFeed[] = [];
    const waiting = [list.find(each => each.did === did)?.feed];

    while (waiting.length > 0) {
        for (const included of waiting.shift()?.includes ?? []) {
            const held = list.find(each => each.did === included);

            if (reached.has(included) || !held) {
                continue;
            }
            reached.add(included);
            found.push(held);
            waiting.push(held.feed);
        }
    }

    return found;
}

const without = (list: string[], item: string) => list.filter(each => each !== item);

// The DIDs that a feed includes, transitively through the user's own feeds,
// that are not the user's own: published feeds, or what cannot be applied.
function publishedIncludes(list: HeldFeed[], did: string): string[] {
    const own = [list.find(each => each.did === did), ...includedBy(list, did)];
    const found = new Set<string>();

    for (const held of own) {
        for (const included of held?.feed?.includes ?? []) {
            if (!list.some(each => each.did === included)) {
                found.add(included);
            }
        }
    }

    return [...found];
}

// What the service says of each of these published feeds, read once for each
// DID while the component is mounted: undefined until it has answered, and
// null where there is no published feed to read through. `again` reads one
// once more.
function usePublished(api: Api, dids: string[]): { read: Record<string, PublishedFeed | null>; again: (did: string) => void } {
    const [read, setRead] = useState<Record<string, PublishedFeed | null>>({});
    const asked = useRef(new Set<string>());
    const wanted = dids.join(' ');
    const ask = useCallback((did: string) => {
        asked.current.add(did);
        api.published(did).then(
            found => setRead(had => ({ ...had, [did]: found ?? null })),
            () => setRead(had => ({ ...had, [did]: null })),
        );
    }, [api]);

    useEffect(() => {
        for (const did of wanted ? wanted.split(' ') : []) {
            if (!asked.current.has(did)) {
                ask(did);
            }
        }
    }, [wanted, ask]);

    return { read, again: ask };
}

// A feed that adds entries to another's lists: one of the user's own feeds,
// or a published feed, with where its page is.
interface Source {
    did: string;
    title: string;
    href: string;
    lists?: FeedLists | null;
}

const ownSource = (held: HeldFeed): Source => ({ did: held.did, title: titleOf(held), href: pathOf({ feed: held.did }), lists: held.feed });
const publishedSource = (found: PublishedFeed): Source => ({ did: found.did, title: found.title.trim() || 'Untitled feed', href: pathOf({ published: found.did }), lists: found });

// One entry of a list on a feed's page: the feed's own, which can be removed
// there, or one that a feed it includes adds, with that feed (`from`). `did`
// is the entry itself: an author's DID, or a label.
interface Entry {
    did: string;
    from?: Source;
}

// The entries of one list of a feed: its own first, then what the feeds it
// includes add, each once, with the first feed that adds it.
function entriesOf(doc: FeedDocument, included: Source[], list: keyof FeedLists): Entry[] {
    const listed = new Set(doc[list]);
    const added: Entry[] = [];

    for (const from of included) {
        for (const did of from.lists?.[list] ?? []) {
            if (!listed.has(did)) {
                listed.add(did);
                added.push({ did, from });
            }
        }
    }

    return [...doc[list].map(did => ({ did })), ...added];
}

// A link to the page of a feed: one of the user's, or a published one.
const FeedLink = ({ feed }: { feed: Source }) => <a className="own" href={feed.href}>{feed.title}</a>;

// The entries of one list of a feed, each an identity: an entry of the feed's
// own with a Remove button, and one from an included feed with the feed it
// comes from. `note` adds to an entry of the feed's own.
function EntryList({ entries, onRemove, note }: { entries: Entry[]; onRemove: (did: string) => void; note?: (did: string) => ReactNode }) {
    return (
        <>
            {entries.map(({ did, from }) => (
                <p key={did}>
                    <Identity did={did} />{' '}
                    {from
                        ? <span className="muted">From <FeedLink feed={from} /></span>
                        : <>{note?.(did)}<button className="quiet" onClick={() => onRemove(did)}>Remove</button></>}
                </p>
            ))}
        </>
    );
}

// Whether two lists hold the same entries, in whatever order.
const sameEntries = (one: string[], other: string[]) => one.length === other.length && new Set([...one, ...other]).size === one.length;

// How often, in milliseconds, a feed's page reads again where its published
// feed stands while the last publish waits to be anchored.
export const STANDING_POLL_MS = 60_000;

// Where a feed stands as published: what the service reads of it, or, where
// it reads nothing, whether its object waits to be anchored.
type Standing = { found: PublishedFeed } | { waiting: boolean } | undefined;

// Publishing one of the user's feeds, and the feed as it is published. The
// confirmation lists what becomes public: the effective lists, `lists`.
//
// `ready` is whether every feed it includes has been read, so that the lists
// are complete: until then nothing is offered to publish.
function Publishing({ api, me, did, entry, lists, ready, feeds }: {
    api: Api; me: Me; did: string; entry: HeldFeed; lists: FeedLists; ready: boolean; feeds: FeedControl;
}) {
    const published = entry.feed?.published;
    const [confirming, setConfirming] = useState(false);
    const [withdrawing, setWithdrawing] = useState(false);
    const [error, setError] = useState('');
    const [standing, setStanding] = useState<Standing>(undefined);
    // The lists as the service has them, where they changed since the user
    // reviewed them: shown in the confirmation in place of the page's.
    const [changed, setChanged] = useState<FeedLists | null>(null);
    const shown = changed ?? lists;
    // Counts the reasons to read where the published feed stands again: a
    // publish, a withdrawal, and each poll while the feed is published.
    const [checks, setChecks] = useState(0);
    // The first publish needs a grant that allows a feed. Publishing again
    // edits the object, which its own grant allows whatever its scope says now.
    const allowed = may(me, 'memeplex:feed');

    useEffect(() => {
        let current = true;

        setStanding(undefined);
        if (!published) {
            return undefined;
        }
        (async () => {
            const found = await api.published(published).catch(() => undefined);
            const said = found ? undefined : await api.state(published);

            if (current) {
                setStanding(found ? { found } : { waiting: said?.state === 'pending' });
            }
        })();

        return () => { current = false; };
    }, [api, published, entry.version, checks]);

    const found = standing && 'found' in standing ? standing.found : undefined;
    const waiting = standing !== undefined && ('waiting' in standing ? standing.waiting : standing.found.pending === true);

    // While the feed is published, where it stands is read again now and
    // then: right after a publish, the indexer may not have seen it yet.
    useEffect(() => {
        if (!published) {
            return undefined;
        }

        const timer = setInterval(() => setChecks(count => count + 1), STANDING_POLL_MS);

        return () => clearInterval(timer);
    }, [published]);

    const publish = async () => {
        const confirmed = shown;

        setConfirming(false);
        setChanged(null);
        setError('');

        const done = await feeds.publish(did, confirmed);

        if ('error' in done) {
            setError(`Your feed was not published: ${done.error}`);
        }
        // The user reviews the lists as they are now, and publishes only when they confirm those.
        if ('changed' in done) {
            setChanged(done.changed);
            setConfirming(true);
        }
        setChecks(count => count + 1);
    };
    const withdraw = async () => {
        setWithdrawing(false);
        setError('');

        const refused = await feeds.withdraw(did);

        if (refused) {
            setError(`Your published feed was not withdrawn: ${refused}`);
        }
        setChecks(count => count + 1);
    };
    const differs = found && !waiting && !(['follows', 'hides', 'labellers', 'hideLabels'] as const).every(list => sameEntries(found[list], lists[list]));

    if (!published && !allowed) {
        return null;
    }

    return (
        <section className="card publishing" aria-labelledby="feed-published">
            <h2 id="feed-published">{published ? 'Published' : 'Publish'}</h2>
            {entry.publishing && <p className="muted">Publishing…</p>}
            {published ? (
                <>
                    <p>
                        Anyone can read through this feed at <a className="own" href={pathOf({ published })}>{linkTo({ published })}</a>{' '}
                        <Copy text={linkTo({ published })} label="Copy link" unable={`Could not copy. The link is ${linkTo({ published })}`} />
                    </p>
                    {waiting && <p className="muted">{WAITS}. Until then, readers see the version published before, if there is one.</p>}
                    {differs && <p className="muted">This feed has changed since it was published.</p>}
                    <p className="muted">Changes to this feed are not published until you publish it again.</p>
                    {!ready && <p className="muted">Loading the feeds this one includes…</p>}
                    <p className="actions">
                        {ready && !confirming && <button disabled={Boolean(entry.publishing)} onClick={() => setConfirming(true)}>Publish again</button>}
                        {!withdrawing && <button className="quiet" disabled={Boolean(entry.publishing)} onClick={() => setWithdrawing(true)}>Withdraw</button>}
                    </p>
                    {withdrawing && (
                        <p role="group" aria-label="Withdraw the published feed">
                            Withdraw the published feed? Its address stops working once the withdrawal is anchored. Your feed stays as it is.{' '}
                            <button onClick={withdraw}>Withdraw published feed</button>{' '}
                            <button className="quiet" onClick={() => setWithdrawing(false)}>Cancel</button>
                        </p>
                    )}
                </>
            ) : (
                <>
                    <p className="muted">Publishing lets anyone read through this feed, and subscribe to it or copy it.</p>
                    {!ready && <p className="muted">Loading the feeds this one includes…</p>}
                    {ready && !confirming && <p><button disabled={Boolean(entry.publishing)} onClick={() => setConfirming(true)}>Publish…</button></p>}
                </>
            )}
            {confirming && ready && (
                <div role="group" aria-label="Publish this feed" className="confirm">
                    {changed && <p role="alert">The lists changed since you reviewed them. These are the lists that will be published now.</p>}
                    <p>Publishing makes these lists public, including what the feeds it includes add. Anyone can read them.</p>
                    <h3>Following</h3>
                    {shown.follows.length === 0 ? <p className="muted">Nobody.</p> : shown.follows.map(each => <p key={each}><Identity did={each} /></p>)}
                    <h3>Blocked</h3>
                    {shown.hides.length === 0 ? <p className="muted">Nobody.</p> : shown.hides.map(each => <p key={each}><Identity did={each} /></p>)}
                    <p className="muted">
                        Whose labels it uses ({shown.labellers.length === 1 ? '1 labeller' : `${shown.labellers.length} labellers`}) and the labels that hide a post
                        {shown.hideLabels.length > 0 ? ` (${shown.hideLabels.join(', ')})` : ''} are published too.
                    </p>
                    <p>
                        <button onClick={publish}>{published ? 'Publish again' : 'Publish feed'}</button>{' '}
                        <button className="quiet" onClick={() => { setConfirming(false); setChanged(null); }}>Cancel</button>
                    </p>
                </div>
            )}
            {error && <p role="alert" className="error">{error}</p>}
        </section>
    );
}

// What each of the reader's own posts in a list says in an edit that waits,
// as the node has it, by the post's DID: the reader is shown their post as
// they left it, marked as waiting, wherever it is listed. `refreshes` counts
// the reads of the list from its start.
function useOwnEdits(api: Api, reader: string, timeline: Publication[] | null, refreshes: number): Record<string, NonNullable<Publication['memeplex']>> {
    const [edits, setEdits] = useState<Record<string, NonNullable<Publication['memeplex']>>>({});
    const looks = useRef(0);
    // What the node said of each post at the version listed, since the list
    // was last read from its start: an older page adds posts to the list, and
    // the ones already asked about are not asked about once more.
    const looked = useRef({ read: -1, found: new Map<string, NonNullable<Publication['memeplex']> | null>() });

    useEffect(() => {
        const look = looks.current += 1;

        if (looked.current.read !== refreshes) {
            looked.current = { read: refreshes, found: new Map() };
        }

        const { found } = looked.current;
        const own = (timeline ?? []).filter(post => post.did && post.memeplex?.author === reader && post.state === 'published' && post.memeplex.kind !== 'feed');
        const show = () => {
            if (look === looks.current) {
                setEdits(Object.fromEntries(own.flatMap(post => {
                    const edit = found.get(`${post.did} ${versionKey(post)}`);

                    return edit ? [[post.did!, edit]] : [];
                })));
            }
        };

        show();
        inTurn(own.filter(post => !found.has(`${post.did} ${versionKey(post)}`)), async post => {
            found.set(`${post.did} ${versionKey(post)}`, awaited(post, await lastOf(api, reader, post)) ?? null);
            // Each as it is read: one the node is slow to give keeps no other from showing.
            show();
        });
    }, [api, reader, timeline, refreshes]);

    return edits;
}

// Makes a feed of the user's and shows it once the service has made it, and
// whether one is being made.
function useMaking(feeds: FeedControl, onMade: (did: string) => void): [boolean, (made: FeedDocument) => Promise<void>] {
    const [making, setMaking] = useState(false);
    const make = async (made: FeedDocument) => {
        setMaking(true);

        const created = await feeds.create(made);

        setMaking(false);
        if (created) {
            onMade(created);
        }
    };

    return [making, make];
}

// The page of one of the user's feeds: what is in it, each entry of its own
// removable, what the feeds it includes add, and the ways to rename, copy,
// publish and delete it, and to make a new one.
function FeedPage({ api, me, did, feeds, site, onChoose, onMade, onDeleted }: {
    api: Api; me: Me; did: string; feeds: FeedControl; site: SiteDefaults;
    // Makes a feed current and shows the timeline through it.
    onChoose: (did: string) => void;
    // Shows a feed just made.
    onMade: (did: string) => void;
    onDeleted: () => void;
}) {
    const entry = feeds.list.find(each => each.did === did);
    const doc = entry?.feed ?? undefined;
    const { load } = feeds;
    // The name as the user is editing it, until they edit it the feed's own.
    const [editing, setTitle] = useState<string | null>(null);
    const [label, setLabel] = useState('');
    // The DID or address of an author to follow, as the user is typing it.
    const [following, setFollowing] = useState('');
    // Whether an address is being looked up, and why the last lookup found no one to follow.
    const [lookingUp, setLookingUp] = useState(false);
    const [notFound, setNotFound] = useState<string | null>(null);
    const [deleting, setDeleting] = useState(false);
    const [making, make] = useMaking(feeds, onMade);
    const included = includedBy(feeds.list, did);
    const others = publishedIncludes(feeds.list, did);
    const { read: published } = usePublished(api, others);
    // The documents of the feed and of the feeds it includes are read when its page is opened.
    const unread = [...(entry ? [entry] : []), ...included].filter(each => each.feed === undefined).map(each => each.did).join(' ');

    useEffect(() => {
        for (const each of unread ? unread.split(' ') : []) {
            load(each);
        }
    }, [unread, load]);

    if (!entry) {
        return <section className="card"><h2>Feed</h2><p className="muted">You have no feed at this address.</p></section>;
    }
    if (entry.feed === undefined) {
        return <section className="card"><h2>{titleOf(entry)}</h2><p className="muted">Loading…</p></section>;
    }
    if (!doc) {
        return <section className="card"><h2>{titleOf(entry)}</h2><p className="muted">This feed could not be read.</p></section>;
    }

    const change = (changing: (doc: FeedDocument) => FeedDocument) => feeds.change(did, changing);
    const unhide = (author: string) => change(now => ({ ...now, hides: without(now.hides, author) }));

    const title = editing ?? doc.title;
    const renamed = feedTitle(title);
    const word = tagWord(label);
    // An author the feed can follow: a DID, and not the user's own, or an
    // address to look up the DID of.
    const typed = following.trim();
    const followable = FEED_DID.test(typed) && typed !== me.did ? typed : '';
    const address = !followable && AUTHOR_ADDRESS.test(typed.toLowerCase()) ? typed.toLowerCase() : '';
    const follow = (author: string) => change(now => (now.follows.includes(author) ? now : { ...now, follows: [...now.follows, author] }));
    const followTyped = () => {
        if (followable) {
            follow(followable);
            setFollowing('');
            return;
        }
        if (!address) {
            return;
        }

        setLookingUp(true);
        setNotFound(null);
        // The feed stores the DID, so a later change to where the address points doesn't change the follow.
        void api.addressOwner(address)
            .then(owner => {
                if (!owner) {
                    setNotFound(`No DID found for ${address}.`);
                }
                else if (owner === me.did) {
                    setNotFound(`${address} is you.`);
                }
                else {
                    follow(owner);
                    setFollowing('');
                }
            })
            .catch(() => setNotFound(`${address} could not be looked up.`))
            .finally(() => setLookingUp(false));
    };
    // What the service could not apply, which a published feed that reads as none is as well.
    // A published feed read since the service last listed it as unavailable is applied.
    const unavailable = new Set([...(entry.unavailable ?? []).filter(each => !published[each]), ...others.filter(each => published[each] === null)]);
    const sources = [
        ...included.map(ownSource),
        ...others.flatMap(each => (published[each] && !unavailable.has(each) ? [publishedSource(published[each]!)] : [])),
    ];
    const follows = entriesOf(doc, sources, 'follows');
    const hides = entriesOf(doc, sources, 'hides');
    const labellers = entriesOf(doc, sources, 'labellers');
    const hideLabels = entriesOf(doc, sources, 'hideLabels');
    const effective = { follows: follows.map(each => each.did), hides: hides.map(each => each.did), labellers: labellers.map(each => each.did), hideLabels: hideLabels.map(each => each.did) };
    // Whether every feed it includes has been read: its own feeds from their vaults, and each published one by the service.
    const ready = included.every(each => each.feed !== undefined) && others.every(each => published[each] !== undefined);

    return (
        <section className="feed-page">
            <section className="card">
                <h2>{titleOf(entry)}</h2>
                <p className="muted">
                    {feeds.current === did ? 'Your current feed. ' : ''}
                    {doc.published ? 'This site keeps it for you, and a copy of it is published.' : 'This site keeps it for you and publishes it nowhere.'}
                </p>
                {feeds.current !== did && <p><button onClick={() => onChoose(did)}>Read through this feed</button></p>}
                <form
                    className="rename"
                    onSubmit={event => {
                        event.preventDefault();
                        if (renamed && renamed !== doc.title) {
                            change(now => ({ ...now, title: renamed }));
                        }
                    }}
                >
                    <label>
                        Name
                        <input value={title} onChange={event => setTitle(event.target.value)} />
                    </label>
                    <button disabled={!renamed || renamed === doc.title}>Rename</button>
                </form>
                <p className="actions">
                    <button className="quiet" disabled={making} onClick={() => {
                        const { published: _published, ...copied } = doc;

                        void _published;
                        make({ ...copied, title: feedTitle(`${titleOf(entry)} (copy)`) });
                    }}>Copy</button>
                    <button className="quiet" disabled={making} onClick={() => make(emptyFeed('New feed', site))}>New feed</button>
                    {feeds.list.length > 1 && !deleting && !doc.published
                        && <button className="quiet" onClick={() => setDeleting(true)}>Delete</button>}
                </p>
                {feeds.list.length > 1 && doc.published && <p className="muted">To delete this feed, withdraw its published feed first.</p>}
                {deleting && !doc.published && (
                    <p role="group" aria-label="Delete this feed">
                        Delete {titleOf(entry)}? This cannot be undone.{' '}
                        <button onClick={() => { feeds.remove(did); setDeleting(false); onDeleted(); }}>Delete feed</button>{' '}
                        <button className="quiet" onClick={() => setDeleting(false)}>Cancel</button>
                    </p>
                )}
            </section>

            <Publishing api={api} me={me} did={did} entry={entry} lists={effective} ready={ready} feeds={feeds} />

            <section className="card" aria-labelledby="feed-follows">
                <h2 id="feed-follows">Following</h2>
                {follows.length === 0 && <p className="muted">Nobody yet. Follow an author from their page, or by their DID or address here.</p>}
                <EntryList entries={follows} onRemove={each => change(now => ({ ...now, follows: without(now.follows, each) }))} />
                <form
                    onSubmit={event => {
                        event.preventDefault();
                        followTyped();
                    }}
                >
                    <label>
                        Follow an author
                        <input
                            value={following}
                            onChange={event => { setFollowing(event.target.value); setNotFound(null); }}
                            disabled={lookingUp}
                            placeholder="did:cid:… or name@domain"
                        />
                    </label>
                    <button disabled={(!followable && !address) || lookingUp}>{lookingUp ? 'Looking up…' : 'Follow'}</button>
                    {notFound && <p role="alert" className="error">{notFound}</p>}
                </form>
            </section>

            <section className="card" aria-labelledby="feed-hides">
                <h2 id="feed-hides">Blocked</h2>
                <p className="muted">Their posts, replies and reactions are left out of everything read through this feed.</p>
                {hides.length === 0 && <p className="muted">Nobody. Block an author from their page.</p>}
                <EntryList entries={hides} onRemove={unhide} />
            </section>

            <section className="card" aria-labelledby="feed-labellers">
                <h2 id="feed-labellers">Labellers</h2>
                <p className="muted">Their tags are shown as labels on a post, and the labels below collapse it.</p>
                {labellers.length === 0 && <p className="muted">None. Use an author's labels from their page.</p>}
                <EntryList
                    entries={labellers}
                    onRemove={each => change(now => ({ ...now, labellers: without(now.labellers, each) }))}
                    note={each => site.labellers.includes(each) && <span className="muted">From this site </span>}
                />
            </section>

            <section className="card" aria-labelledby="feed-labels">
                <h2 id="feed-labels">Labels that hide a post</h2>
                {hideLabels.length === 0 && <p className="muted">None. No label collapses a post.</p>}
                <p className="labels-list">
                    {hideLabels.map(({ did: each, from }) => (
                        <span key={each} className="label">
                            <span className="tag">{each}</span>
                            {from
                                ? <span className="muted"> from <FeedLink feed={from} /></span>
                                : <button className="quiet" aria-label={`Remove ${each}`} onClick={() => change(now => ({ ...now, hideLabels: without(now.hideLabels, each) }))}>×</button>}
                        </span>
                    ))}
                </p>
                <form
                    onSubmit={event => {
                        event.preventDefault();
                        if (word) {
                            change(now => (now.hideLabels.includes(word) ? now : { ...now, hideLabels: [...now.hideLabels, word] }));
                            setLabel('');
                        }
                    }}
                >
                    <label>
                        Add a label
                        <input value={label} onChange={event => setLabel(event.target.value)} placeholder="spam" />
                    </label>
                    <button disabled={!word}>Add</button>
                </form>
            </section>

            {(doc.includes ?? []).length > 0 && <section className="card" aria-labelledby="feed-includes">
                <h2 id="feed-includes">Includes</h2>
                <p className="muted">The lists of these feeds are added to this one's.</p>
                {(doc.includes ?? []).map(each => {
                    const held = feeds.list.find(one => one.did === each);
                    const found = published[each];

                    return (
                        <p key={each}>
                            {held
                                ? <><FeedLink feed={ownSource(held)} />{held.feed === null && <span className="muted"> could not be read</span>}</>
                                : found && !unavailable.has(each)
                                    ? <><FeedLink feed={publishedSource(found)} /> <span className="muted">published by</span> <Identity did={found.author} /></>
                                    : <>Feed <span className="mono" title={each}>{short(each)}</span></>}
                            {unavailable.has(each) && <span className="muted"> Not applied: it is not a published feed this site can read.</span>}
                            {!held && found === undefined && !unavailable.has(each) && <span className="muted"> Loading…</span>}{' '}
                            <button className="quiet" onClick={() => change(now => ({ ...now, includes: without(now.includes ?? [], each) }))}>Remove</button>
                        </p>
                    );
                })}
            </section>}
        </section>
    );
}

// A published feed, at its own address: its title and author, and the
// timeline through it, which anyone can read. A signed-in user can subscribe
// to it, which makes a feed of their own that includes it, or copy it, which
// makes one with the same lists. Its author is shown the feed it was
// published from instead.
function PublishedFeedPage({ base, api, me, did, list, onList, feeds, listed: feedsListed, onMade, onOpen, onRead }: {
    // `base` reads the service; `api` reads through this feed. `listed` is
    // whether the user's feeds could be listed: where they could not, nothing
    // is known of which of them this feed was published from. `list` is the
    // tab of its timeline that is shown.
    base: Api; api: Api; me: Me; did: string; list: Tab; onList: (list: Tab) => void; feeds: FeedControl; listed: boolean;
    onMade: (did: string) => void;
    onOpen: (publication: Publication) => void;
    // Told what the feed was read as each time it is read: null where there is none to read.
    onRead?: (found: PublishedFeed | null) => void;
}) {
    const visitor = me === VISITOR;
    const [found, setFound] = useState<PublishedFeed | null | undefined>(undefined);
    const told = useRef(onRead);

    told.current = onRead;
    useEffect(() => {
        if (found !== undefined) {
            told.current?.(found);
        }
    }, [found]);
    const [timeline, setTimeline] = useState<Publication[] | null>(null);
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const [error, setError] = useState('');
    const [making, make] = useMaking(feeds, onMade);
    const reads = useRef(0);
    // How many times the timeline has been read from its start.
    const [loads, setLoads] = useState(0);
    // The list is treated as the user's main list is: without what the user
    // withdrew, and with the user's own posts as their edits left them.
    const withdrawn = useContext(Withdrawn).dids;
    const edits = useOwnEdits(api, me.did, timeline, loads);
    // An embed in a post's text is read again with this list, not with the reader's main one.
    const embeds = useContext(Embeds);
    const embedding = useMemo(() => (embeds ? { ...embeds, read: loads } : undefined), [embeds, loads]);

    useEffect(() => {
        let current = true;

        base.published(did).then(
            read => { if (current) setFound(read ?? null); },
            failure => { if (current) { setFound(null); setError(message(failure)); } },
        );

        return () => { current = false; };
    }, [base, did]);

    const load = useCallback(async (older?: { shown: Publication[]; from: number }) => {
        const mine = reads.current += 1;

        // The feed itself is read again with the first page, since its author
        // may have published it again; what was read stays where this fails.
        if (!older) {
            base.published(did).then(
                read => { if (mine === reads.current) setFound(read ?? null); },
                () => undefined,
            );
        }
        try {
            const page = await api.timeline(null, older?.from ?? 0, ...kindsOf(list));

            if (mine !== reads.current) {
                return;
            }

            const known = new Set(older?.shown.map(each => each.did));

            setTimeline([...older?.shown ?? [], ...page.publications.filter(each => !known.has(each.did))]);
            setFetched((older?.from ?? 0) + (page.read ?? page.publications.length));
            setTotal(page.total);
            if (!older) {
                setLoads(count => count + 1);
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setTimeline(older?.shown ?? []);
                setError(message(failure));
            }
        }
    }, [api, base, did, list]);

    // Another tab's list is put away until this one's is read.
    useLayoutEffect(() => {
        setTimeline(null);
        setFetched(0);
        setTotal(0);
    }, [list]);

    const exists = Boolean(found);

    useEffect(() => {
        if (exists) {
            load();
        }

        return () => { reads.current += 1; };
    }, [exists, load]);

    const own = found && found.author === me.did;
    // The user's feed it was published from, for its author.
    const from = own ? feeds.list.find(each => each.feed?.published === did) : undefined;
    const unread = own && !from ? feeds.list.filter(each => each.feed === undefined).map(each => each.did).join(' ') : '';
    // The author's own feeds are looked through for the one this was published
    // from. Where none is, it was published through another site, and here
    // it is subscribed to and copied like anyone's.
    const looking = Boolean(own && !from && unread);
    // The author's feeds that could not be read, any of which may be the one
    // this was published from.
    const unreadable = own && !from ? feeds.list.filter(each => each.feed === null) : [];
    const offered = !visitor && !from && !looking && (feedsListed || !own) && unreadable.length === 0;
    const { load: loadFeed } = feeds;

    useEffect(() => {
        for (const each of unread ? unread.split(' ') : []) {
            loadFeed(each);
        }
    }, [unread, loadFeed]);

    if (found === undefined) {
        return <section className="card"><h2>Feed</h2><p className="muted">Loading…</p></section>;
    }
    if (!found) {
        return (
            <section className="card">
                <h2>Feed</h2>
                <p className="muted">No published feed is at this address, or it is not anchored yet.</p>
                {error && <p role="alert" className="error">{error}</p>}
            </section>
        );
    }

    const title = found.title.trim() || 'Untitled feed';
    const count = (list: string[], one: string) => `${list.length} ${list.length === 1 ? one : one + 's'}`;
    const listed = timeline?.filter(each => !withdrawn.has(each.did ?? ''));

    return (
        <section className="published-feed">
            <section className="card">
                <h2><MathLine text={title} /></h2>
                <p>A feed published by <Identity did={found.author} /></p>
                <p className="muted">
                    It follows {count(found.follows, 'author')}, blocks {count(found.hides, 'author')}, and uses the labels of {count(found.labellers, 'labeller')}.
                </p>
                <p className="actions">
                    {offered && (
                        <>
                            <button
                                disabled={making}
                                onClick={() => make({ feed: 1, title: feedTitle(title), follows: [], hides: [], labellers: [], hideLabels: [], includes: [did] })}
                            >
                                Subscribe
                            </button>
                            <button
                                className="quiet"
                                disabled={making}
                                onClick={() => make({ feed: 1, title: feedTitle(`${title} (copy)`), follows: found.follows, hides: found.hides, labellers: found.labellers, hideLabels: found.hideLabels })}
                            >
                                Copy
                            </button>
                        </>
                    )}
                    {own && from && <a className="own" href={pathOf({ feed: from.did })}>Your feed {titleOf(from)}, which this is published from</a>}
                    <Copy text={linkTo({ published: did })} label="Copy link" unable={`Could not copy. The link is ${linkTo({ published: did })}`} />
                </p>
                {own && offered && <p className="muted">You published this feed through another site, which is where it is changed and withdrawn.</p>}
                {own && !visitor && !feedsListed && <p className="muted">Your feeds could not be read, so it is not known whether this one was published from here.</p>}
                {unreadable.length > 0 && (
                    <p className="muted">
                        Some of your feeds could not be read, so it is not known whether this one was published from here.{' '}
                        <button className="quiet" onClick={() => unreadable.forEach(each => loadFeed(each.did))}>Try again</button>
                    </p>
                )}
                {offered && (
                    <p className="muted">
                        Subscribing makes a feed of yours that takes in this one&apos;s lists, and their changes. A copy has the same lists, and does not change with this one.
                    </p>
                )}
            </section>
            <Tabs label="What of the feed's timeline is listed" tabs={timelineTabs()} selected={list} onSelect={onList} panel="published-list" />
            <section id="published-list" role="tabpanel" aria-labelledby="published-timeline">
                <h2 id="published-timeline">Timeline <button className="quiet" onClick={() => { api.reread(); load(); }}>Refresh</button></h2>
                {error && <p role="alert" className="error">{error}</p>}
                {timeline === null && <p className="muted">Loading…</p>}
                {listed?.length === 0 && <p className="muted">Nothing here yet.</p>}
                {/* What a post here embeds or boosts is read again with each read of this list. */}
                <Embeds.Provider value={embedding}><Reads.Provider value={loads}>{listed?.map(each => (
                    <Post
                        key={each.did}
                        publication={each.did && edits[each.did] ? pendingAs(each, edits[each.did]) : each}
                        waiting={Boolean(each.did && edits[each.did])}
                        answers
                        onOpen={opened => onOpen(opened)}
                    />
                ))}</Reads.Provider></Embeds.Provider>
                {timeline && fetched < total && (
                    <button className="quiet" onClick={() => load({ shown: timeline, from: fetched })}>Older</button>
                )}
            </section>
        </section>
    );
}

// The search box in the header. What is searched for is shown on the search
// page at its own address; an empty search shows what was published recently.
function SearchBox({ initial, onSearch }: { initial: string; onSearch: (query: string) => void }) {
    const [text, setText] = useState(initial);

    return (
        <form role="search" className="search" onSubmit={event => { event.preventDefault(); onSearch(text.trim()); }}>
            <input type="search" aria-label="Search" placeholder="Search" maxLength={200} value={text} onChange={event => setText(event.target.value)} />
        </form>
    );
}

// An author found by name. The name is the author's claim, so it is shown as
// text with the DID beside it, and links to the author's page, where they
// can be followed.
function FoundAuthorItem({ author }: { author: FoundAuthor }) {
    const count = `${author.publications} ${author.publications === 1 ? 'publication' : 'publications'}`;

    return (
        <li className="card found-author">
            <a className="own identity" href={pathOf({ author: author.did })} title="Posts by this author">
                <Picture key={author.did} did={author.did} />
                <span className="who">
                    <span className="called"><strong>{author.name}</strong></span>
                    <span className="mono" title={author.did}>{short(author.did)}</span>
                </span>
            </a>
            <span className="muted">{count}, the latest {new Date(author.latest).toLocaleDateString()}</span>
        </li>
    );
}

// One list of publications that a find page shows, read a page at a time:
// results of a search, the publications with a tag, or what was published
// recently. It is listed as the timeline is: the same cards, collapsed where
// a label hides them, without what the user withdrew, and with the user's
// own posts as their pending edits left them.
function FoundList({ api, me, read, label, onOpen }: {
    api: Api; me: Me; label: string;
    read: (offset: number) => Promise<{ total: number; publications: Publication[] }>;
    onOpen: (publication: Publication) => void;
}) {
    const [list, setList] = useState<Publication[] | null>(null);
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const [error, setError] = useState('');
    // How many times the list has been read from its start.
    const [loads, setLoads] = useState(0);
    const reads = useRef(0);
    const withdrawn = useContext(Withdrawn).dids;
    const edits = useOwnEdits(api, me.did, list, loads);
    const embeds = useContext(Embeds);
    const embedding = useMemo(() => (embeds ? { ...embeds, read: loads } : undefined), [embeds, loads]);

    const load = useCallback(async (older?: { shown: Publication[]; from: number }) => {
        const mine = reads.current += 1;

        try {
            const page = await read(older?.from ?? 0);

            if (mine !== reads.current) {
                return;
            }

            const known = new Set(older?.shown.map(each => each.did));

            setList([...older?.shown ?? [], ...page.publications.filter(each => !known.has(each.did))]);
            setFetched((older?.from ?? 0) + page.publications.length);
            setTotal(page.total);
            setError('');
            if (!older) {
                setLoads(count => count + 1);
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setList(older?.shown ?? []);
                // A first page that failed leaves nothing to read on from.
                if (!older) {
                    setFetched(0);
                    setTotal(0);
                }
                setError(message(failure));
            }
        }
    }, [read]);

    useEffect(() => {
        setList(null);
        load();

        return () => { reads.current += 1; };
    }, [load]);

    const listed = list?.filter(each => !withdrawn.has(each.did ?? ''));

    return (
        <section aria-label={label}>
            <h2>{label} <button className="quiet" onClick={() => { api.reread(); load(); }}>Refresh</button></h2>
            {error && <p role="alert" className="error">{error}</p>}
            {list === null && <p className="muted">Loading…</p>}
            {listed?.length === 0 && !error && <p className="muted">Nothing found.</p>}
            <Embeds.Provider value={embedding}><Reads.Provider value={loads}>{listed?.map(each => (
                <Post
                    key={each.did}
                    publication={each.did && edits[each.did] ? pendingAs(each, edits[each.did]) : each}
                    waiting={Boolean(each.did && edits[each.did])}
                    answers
                    onOpen={onOpen}
                />
            ))}</Reads.Provider></Embeds.Provider>
            {list && fetched < total && (
                <button className="quiet" onClick={() => load({ shown: list, from: fetched })}>Older</button>
            )}
        </section>
    );
}

// The authors whose claimed name matches a search, a page at a time.
function FoundAuthors({ api, query }: { api: Api; query: string }) {
    const [found, setFound] = useState<FoundAuthor[] | null>(null);
    // How many authors have been read, which is more than are shown when a
    // later page repeats one.
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const [error, setError] = useState('');
    const reads = useRef(0);

    const load = useCallback(async (more?: { shown: FoundAuthor[]; from: number }) => {
        const mine = reads.current += 1;

        try {
            const page = await api.authors(query, more?.from ?? 0);

            if (mine === reads.current) {
                const known = new Set(more?.shown.map(each => each.did));

                setFound([...more?.shown ?? [], ...page.authors.filter(each => !known.has(each.did))]);
                setFetched((more?.from ?? 0) + page.authors.length);
                setTotal(page.total);
                setError('');
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setFound(more?.shown ?? []);
                if (!more) {
                    setFetched(0);
                    setTotal(0);
                }
                setError(message(failure));
            }
        }
    }, [api, query]);

    useEffect(() => {
        setFound(null);
        load();

        return () => { reads.current += 1; };
    }, [load]);

    return (
        <section aria-label="Authors">
            <h2>Authors</h2>
            <p className="muted">A name is what an author calls themselves, and anyone can use any name. The DID beside it is who they are.</p>
            {error && <p role="alert" className="error">{error}</p>}
            {found === null && <p className="muted">Loading…</p>}
            {found?.length === 0 && !error && <p className="muted">No author found.</p>}
            {found && found.length > 0 && <ul className="found-authors">{found.map(each => <FoundAuthorItem key={each.did} author={each} />)}</ul>}
            {found && fetched < total && <button className="quiet" onClick={() => load({ shown: found, from: fetched })}>More authors</button>}
        </section>
    );
}

// The search page, which lists the publications and the authors a search
// finds, or with nothing searched for, what was published recently; and the
// page of the publications whose authors gave them one tag, or to which the
// labellers read with applied it as a label. Each is read as
// the timeline is: through the user's feed, or for a visitor through the
// site's feed or with the site's labellers.
function FindPage({ api, me, route, onOpen }: { api: Api; me: Me; route: FindRoute; onOpen: (publication: Publication) => void }) {
    const query = 'search' in route ? route.search.trim() : '';
    const tag = 'tag' in route ? route.tag : undefined;
    const read = useCallback((offset: number) => (tag !== undefined
        ? api.tagged(tag, offset)
        : query ? api.search(query, offset) : api.recent(offset)), [api, tag, query]);

    if (tag !== undefined) {
        return (
            <section className="find">
                <section className="card"><h2>Tagged <span className="tag">{tag}</span></h2></section>
                <FoundList api={api} me={me} read={read} label="Publications" onOpen={onOpen} />
            </section>
        );
    }

    return (
        <section className="find">
            {query
                ? <section className="card"><h2>Search for <span className="query">{query}</span></h2></section>
                : <section className="card"><h2>Search</h2><p className="muted">Nothing searched for yet, so here is what was published recently, newest first.</p></section>}
            <FoundList api={api} me={me} read={read} label={query ? 'Publications' : 'Recent'} onOpen={onOpen} />
            {query && <FoundAuthors api={api} query={query} />}
        </section>
    );
}

// The site's block lists as an admin sees them, read when the admin's pages
// open and again after each change. `lists` is undefined until read, and null
// for anyone who is not an admin.
function useSiteBlocklists(api: Api, admin: boolean) {
    const [lists, setLists] = useState<AdminBlocklists | null | undefined>(admin ? undefined : null);
    const [error, setError] = useState('');
    const reads = useRef(0);

    const reload = useCallback(async () => {
        if (!admin) {
            return;
        }

        const read = reads.current += 1;

        try {
            const found = await api.admin.blocklists();

            if (read === reads.current) {
                setLists(found);
                setError('');
            }
        }
        catch (failure) {
            if (read === reads.current) {
                setError(message(failure));
            }
        }
    }, [api, admin]);

    useEffect(() => { reload(); }, [reload]);

    const block = useCallback(async (did: string, on: boolean): Promise<string | void> => {
        try {
            await (on ? api.admin.block(did) : api.admin.unblock(did));
        }
        catch (failure) {
            return message(failure);
        }
        await reload();

        return undefined;
    }, [api, reload]);

    const create = useCallback(async (): Promise<string | void> => {
        try {
            await api.admin.createBlocklist();
        }
        catch (failure) {
            return message(failure);
        }
        await reload();

        return undefined;
    }, [api, reload]);

    // Blocking from a post or an author's page is offered only where the
    // site's own list is applied, so that what is offered takes effect.
    const site = lists?.site;
    const members = useMemo(() => new Set(site?.members.map(each => each.did)), [site]);
    const blocking = useMemo<SiteBlocking | undefined>(() => (site?.applied ? { members, block } : undefined), [site, members, block]);

    return { lists, error, reload, block, create, blocking };
}

// The environment variable behind each of the site's settings.
const SETTINGS: [keyof AdminSettings, string, string][] = [
    ['feed', 'Default feed', 'ARCHON_MEMEPOOL_FEED'],
    ['featured', 'Featured authors', 'ARCHON_MEMEPOOL_FEATURED'],
    ['labellers', 'Labellers', 'ARCHON_MEMEPOOL_LABELLERS'],
    ['blocklists', 'Block lists', 'ARCHON_MEMEPLEX_BLOCKLISTS'],
    ['publicURL', 'Public address', 'ARCHON_MEMEPOOL_PUBLIC_URL'],
    ['walletURL', 'Web wallet', 'ARCHON_MEMEPOOL_WALLET_URL'],
];

const INDEXER: Record<AdminStatus['indexer'], string> = {
    ready: 'Ready: it has read every DID on the node once.',
    reading: 'Still reading the node for the first time. Its views answer once it has read every DID.',
    unreachable: 'Did not answer.',
    none: 'This site has no indexer (ARCHON_MEMEPLEX_INDEXER_URL).',
};

// A number of bytes, for a person.
const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

// One of the admin page's sections, read when the page opens and again on Refresh.
// The kinds of object a site can prefer a registry for, as the pages name them.
const KIND_NAMES: Record<string, string> = {
    post: 'Posts and articles',
    paper: 'Papers',
    reply: 'Replies',
    rating: 'Ratings',
    tag: 'Tags and reactions',
    feed: 'Published feeds',
    collection: 'Collections',
};

// The registry the admin prefers for each kind of object. A new object goes
// under the user's grant on its kind's registry where they have one, and
// under any grant that allows it otherwise.
function AdminRegistryChoice({ api }: { api: Api }) {
    const read = useAdminRead(useCallback(() => api.admin.registries(), [api]));
    const [draft, setDraft] = useState<Record<string, string> | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ error?: string; saved?: true }>({});
    // The choice as the last save returned it, until the service is read again,
    // so that a slow or failed read does not show the choice from before it.
    const [saved, setSaved] = useState<Record<string, string> | undefined>(undefined);
    const found = read.found;
    const stored = saved ?? found?.chosen ?? {};
    const chosen = draft ?? stored;
    const changed = found !== undefined && (
        Object.keys(chosen).length !== Object.keys(stored).length || Object.entries(chosen).some(([kind, registry]) => stored[kind] !== registry)
    );

    useEffect(() => { setSaved(undefined); }, [found]);

    const save = async () => {
        setBusy(true);
        try {
            const answer = await api.admin.setRegistries(chosen);

            setSaved(answer.chosen);
            setDraft(undefined);
            setSaid({ saved: true });
            read.again();
        }
        catch (failure) {
            setSaid({ error: message(failure) });
        }
        finally {
            setBusy(false);
        }
    };

    return (
        <section className="card" aria-labelledby="admin-registries">
            <h3 id="admin-registries">Where each kind is published</h3>
            <p className="muted">
                A new post, reply or other object goes under the user&apos;s grant on the registry chosen for its kind, where they have one,
                and under any grant of theirs that allows it otherwise. Users are asked for grants on the registries chosen here.
                A change applies at once to what is published from then on.
            </p>
            {read.error && <p role="alert" className="error">{read.error}</p>}
            {!found && !read.error && <p className="muted">Loading…</p>}
            {found && (
                <form className="registries" onSubmit={event => { event.preventDefault(); save(); }}>
                    <table>
                        <tbody>
                            {found.kinds.map(kind => {
                                const value = chosen[kind] ?? '';
                                const unsupported = value && !found.registries.includes(value);

                                return (
                                    <tr key={kind}>
                                        <th scope="row"><label htmlFor={`registry-${kind}`}>{KIND_NAMES[kind] ?? kind}</label></th>
                                        <td>
                                            <select
                                                id={`registry-${kind}`}
                                                value={value}
                                                disabled={busy}
                                                onChange={event => {
                                                    const { [kind]: _left, ...rest } = chosen;

                                                    setSaid({});
                                                    setDraft(event.target.value ? { ...rest, [kind]: event.target.value } : rest);
                                                }}
                                            >
                                                <option value="">No preference</option>
                                                {found.registries.map(registry => <option key={registry} value={registry}>{registry}</option>)}
                                                {unsupported && <option value={value}>{value} (not supported now)</option>}
                                            </select>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {found.registries.length === 0 && <p className="muted">The node supports no registry a grant may be on.</p>}
                    <p>
                        <button disabled={busy || !changed}>{busy ? 'Saving…' : 'Save'}</button>{' '}
                        {changed && <button type="button" className="quiet" disabled={busy} onClick={() => { setDraft(undefined); setSaid({}); }}>Discard changes</button>}
                    </p>
                    {said.saved && !changed && <p className="muted" role="status">Saved.</p>}
                    {said.error && <p role="alert" className="error">{said.error}</p>}
                </form>
            )}
        </section>
    );
}

function useAdminRead<T>(read: () => Promise<T>): { found: T | undefined; error: string; again: () => void } {
    const [found, setFound] = useState<T | undefined>(undefined);
    const [error, setError] = useState('');
    const reads = useRef(0);
    const again = useCallback(() => {
        const mine = reads.current += 1;

        read().then(
            value => { if (mine === reads.current) { setFound(value); setError(''); } },
            failure => { if (mine === reads.current) setError(message(failure)); },
        );
    }, [read]);

    useEffect(() => { again(); }, [again]);

    return { found, error, again };
}

// The page for the site's admins: the service's status, the site's block
// lists, the settings the site runs with, how much it is used, and who is
// signed in. Anyone else at its address is told there is nothing for them there.
function AdminPage(props: {
    api: Api; me: Me; blocklists: ReturnType<typeof useSiteBlocklists>;
    // Ending the admin's own session signs them out: what the session still
    // has to send is sent first, and the pages are then shown as signed out.
    onLeaving: () => Promise<boolean>;
    onSignedOut: () => void;
}) {
    if (!props.me.admin) {
        return <section className="card"><h2>Admin</h2><p className="muted">There is nothing for you at this address.</p></section>;
    }

    return <AdminSections {...props} />;
}

function AdminSections({ api, blocklists, onLeaving, onSignedOut }: {
    api: Api; blocklists: ReturnType<typeof useSiteBlocklists>; onLeaving: () => Promise<boolean>; onSignedOut: () => void;
}) {
    const status = useAdminRead(useCallback(() => api.admin.status(), [api]));
    const settings = useAdminRead(useCallback(() => api.admin.settings(), [api]));
    const use = useAdminRead(useCallback(() => api.admin.use(), [api]));
    const sessions = useAdminRead(useCallback(() => api.admin.sessions(), [api]));
    const [blocking, setBlocking] = useState('');
    const [said, setSaid] = useState('');
    const [busy, setBusy] = useState(false);
    const { lists, error: listsError } = blocklists;
    const site = lists?.site;
    const changing = async (change: () => Promise<string | void>) => {
        setBusy(true);
        setSaid((await change()) || '');
        setBusy(false);
    };
    const end = async (id: string, own: boolean) => {
        try {
            if (own && !await onLeaving()) {
                return;
            }

            const { self } = await api.admin.endSession(id);

            if (self) {
                onSignedOut();
                return;
            }
            sessions.again();
        }
        catch (failure) {
            setSaid(message(failure));
        }
    };
    const failed = (error: string) => error && <p role="alert" className="error">{error}</p>;

    return (
        <section className="admin">
            <h2>Admin</h2>

            <section className="card" aria-labelledby="admin-status">
                <h3 id="admin-status">Status <button className="quiet" onClick={status.again}>Refresh</button></h3>
                {failed(status.error)}
                {!status.found && !status.error && <p className="muted">Loading…</p>}
                {status.found && (
                    <>
                        <dl>
                            <dt>Indexer</dt>
                            <dd>{INDEXER[status.found.indexer]}</dd>
                            <dt>Service</dt>
                            <dd className="mono">{status.found.did}</dd>
                            <dt>Can publish on</dt>
                            <dd>{status.found.registries.join(', ') || 'No registry that a grant may be on. The service can ask for no grant.'}</dd>
                            <dt>Version</dt>
                            <dd>{status.found.version.version} ({status.found.version.commit})</dd>
                        </dl>
                        <h4>Recent failures</h4>
                        <p className="muted">The last 50 requests the service answered with a server error since it started.</p>
                        {status.found.failures.length === 0
                            ? <p className="muted">None.</p>
                            : (
                                <ul className="failures">
                                    {status.found.failures.map((each, index) => (
                                        <li key={index}>
                                            <time>{new Date(each.time).toLocaleString()}</time> <span className="mono">{each.method} {each.route}</span> {each.status}
                                        </li>
                                    ))}
                                </ul>
                            )}
                    </>
                )}
            </section>

            <section className="card" aria-labelledby="admin-blocked">
                <h3 id="admin-blocked">Blocked on this site <button className="quiet" onClick={blocklists.reload}>Refresh</button></h3>
                {failed(listsError)}
                {said && <p role="alert" className="error">{said}</p>}
                {lists === undefined && !listsError && <p className="muted">Loading…</p>}
                {lists && !site && (
                    <>
                        <p className="muted">None of the block lists this site applies belongs to its service, so the service can change none of them.</p>
                        <button disabled={busy} onClick={() => changing(blocklists.create)}>Create this site&apos;s block list</button>
                    </>
                )}
                {site && (
                    <>
                        <p>This site&apos;s block list is <span className="mono">{site.did}</span>.</p>
                        {site.applied
                            ? <p className="muted">It is applied. A change takes effect here within a minute, when the service next reads its lists, and in the indexer once the indexer sees that the list changed.</p>
                            : (
                                <p className="note">
                                    It is not applied yet. Add its DID to ARCHON_MEMEPLEX_BLOCKLISTS, which the indexer and the service both read,
                                    and restart them. Until then it can be changed, but blocks nothing.
                                </p>
                            )}
                        <form
                            className="inline"
                            onSubmit={event => {
                                event.preventDefault();
                                const did = blocking.trim();

                                if (!FEED_DID.test(did)) {
                                    setSaid('Enter the DID of an author or a publication.');
                                    return;
                                }
                                changing(async () => {
                                    const failure = await blocklists.block(did, true);

                                    if (!failure) {
                                        setBlocking('');
                                    }

                                    return failure;
                                });
                            }}
                        >
                            <label>
                                DID to block{' '}
                                <input value={blocking} onChange={event => setBlocking(event.target.value)} placeholder="did:cid:…" />
                            </label>{' '}
                            <button disabled={busy}>Block</button>
                        </form>
                        {site.members.length === 0
                            ? <p className="muted">Nobody and nothing is on it.</p>
                            : (
                                <ul className="members">
                                    {site.members.map(each => (
                                        <li key={each.did}>
                                            {each.kind === 'agent'
                                                ? <Identity did={each.did} />
                                                : each.kind === 'asset'
                                                    ? <a className="own" href={pathOf({ publication: each.did })}><span className="mono" title={each.did}>{short(each.did)}</span></a>
                                                    : <span className="mono" title={each.did}>{short(each.did)}</span>}{' '}
                                            <button className="quiet" disabled={busy} aria-label={`Unblock ${each.did}`} onClick={() => changing(() => blocklists.block(each.did, false))}>Unblock</button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                    </>
                )}
                {lists && lists.others.length > 0 && (
                    <>
                        <h4>Other lists this site applies</h4>
                        <p className="muted">These belong to someone else, who changes them.</p>
                        <ul className="lists">
                            {lists.others.map(each => (
                                <li key={each.did}>
                                    <span className="mono" title={each.did}>{short(each.did)}</span>{' '}
                                    {each.owner && <>owned by <Identity did={each.owner} /> </>}
                                    {each.error ? <span className="error">{each.error === 'not a group' ? 'is not a group' : 'cannot be read'}</span> : <span className="muted">{each.members === 1 ? '1 member' : `${each.members} members`}</span>}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </section>

            <AdminRegistryChoice api={api} />

            <section className="card" aria-labelledby="admin-settings">
                <h3 id="admin-settings">Site settings</h3>
                <p className="muted">Each is an environment variable that the service reads when it starts. To change one, set it and restart the service.</p>
                {failed(settings.error)}
                {settings.found && (
                    <dl>
                        {SETTINGS.map(([key, label, variable]) => {
                            const value = settings.found![key];
                            const empty = Array.isArray(value) ? value.length === 0 : !value;

                            return (
                                <div key={key}>
                                    <dt>{label} <span className="mono muted">{variable}</span></dt>
                                    <dd>
                                        {empty && <span className="muted">Not set</span>}
                                        {!empty && key === 'feed' && <a className="own" href={pathOf({ published: value as string })}><span className="mono" title={value as string}>{short(value as string)}</span></a>}
                                        {!empty && (key === 'featured' || key === 'labellers') && (value as string[]).map(did => <Identity key={did} did={did} />)}
                                        {!empty && key === 'blocklists' && (value as string[]).map(did => <span key={did} className="mono" title={did}>{short(did)} </span>)}
                                        {!empty && (key === 'publicURL' || key === 'walletURL') && <span className="mono">{value as string}</span>}
                                    </dd>
                                </div>
                            );
                        })}
                    </dl>
                )}
            </section>

            <section className="card" aria-labelledby="admin-use">
                <h3 id="admin-use">Use <button className="quiet" onClick={use.again}>Refresh</button></h3>
                {failed(use.error)}
                {use.found && (
                    <dl>
                        <dt>Users with settings</dt>
                        <dd>
                            {use.found.vaults}
                            <p className="muted">Users for whom the service keeps a settings vault, which it makes the first time a signed-in user&apos;s feeds are read. The service keeps no other record of its users.</p>
                        </dd>
                        <dt>Uploads in the last hour</dt>
                        <dd>
                            {use.found.uploads.stored} images and files stored for {use.found.uploads.users === 1 ? '1 user' : `${use.found.uploads.users} users`}
                            {use.found.uploads.atLimit === 1 && '; 1 user has reached the hourly limit'}
                            {use.found.uploads.atLimit > 1 && `; ${use.found.uploads.atLimit} users have reached the hourly limit`}
                            <p className="muted">
                                Each user may try {use.found.uploads.perUser} uploads in an hour, and a failed upload counts against that limit but not as stored.
                                Both counts are kept in memory and start again when the service restarts. There is no limit for the site as a whole.
                            </p>
                        </dd>
                        <dt>The service&apos;s wallet</dt>
                        <dd>
                            {sizeOf(use.found.wallet.bytes)}, {use.found.wallet.aliases} aliases
                            <p className="muted">The size of the wallet as the service&apos;s Keymaster exports it, encrypted. It holds an alias for each settings vault, and grows with what the service creates.</p>
                        </dd>
                    </dl>
                )}
            </section>

            <section className="card" aria-labelledby="admin-sessions">
                <h3 id="admin-sessions">Signed in <button className="quiet" onClick={sessions.again}>Refresh</button></h3>
                <p className="muted">Sessions are kept in memory, so they all end when the service restarts.</p>
                {failed(sessions.error)}
                {sessions.found && (
                    <ul className="sessions">
                        {sessions.found.map(each => (
                            <li key={each.id}>
                                <Identity did={each.did} />{each.current && <span className="muted"> (you)</span>}
                                <span className="muted"> began {new Date(each.started).toLocaleString()}, last used {new Date(each.used).toLocaleString()}</span>{' '}
                                <button className="quiet" onClick={() => end(each.id, each.current)} aria-label={each.current ? 'End your session' : `End the session of ${each.did}`}>End session</button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </section>
    );
}

// The theme the pages are shown in: the system's, unless the user chose light
// or dark. The stylesheet follows the system where the root element has no
// `data-theme`. A copy of the user's choice is kept in this browser under
// THEME, which index.html applies before the page is first painted.
const THEME = 'memepool.theme';

type Theme = 'system' | 'light' | 'dark';

const THEMES: [Theme, string][] = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']];

const themeOf = (preferences: Preferences): Theme => (preferences.theme === 'light' || preferences.theme === 'dark' ? preferences.theme : 'system');

function applyTheme(theme: Theme): void {
    if (theme === 'system') {
        delete document.documentElement.dataset.theme;
    }
    else {
        document.documentElement.dataset.theme = theme;
    }
    try {
        if (theme === 'system') {
            localStorage.removeItem(THEME);
        }
        else {
            localStorage.setItem(THEME, theme);
        }
    }
    catch {
        // A browser that keeps nothing applies the theme once the preferences are read.
    }
}

// Removes everything this browser keeps for a user.
function forgetIn(reader: string): void {
    for (const key of [WAITING, PENDING, WITHDRAWN, CONTINUED, MOVED, SEEN, SEEN_TIMELINE, LABELLERS]) {
        try {
            localStorage.removeItem(key + reader);
        }
        catch {
            // Nothing is kept in a browser that keeps nothing.
        }
    }
    applyTheme('system');
}

// The user's preferences, as the service keeps them, with each change shown at
// once. Changes are sent one at a time, each with only the key it changes,
// which the service merges into what it has. A change that is not saved is
// undone, and the user is told. `known` says whether the preferences were read,
// or the user has changed one since.
function usePreferences(api: Api, kept: Preferences | undefined, sending: boolean) {
    const [stored, setStored] = useState<Preferences>(kept ?? {});
    const [pending, setPending] = useState<{ key: string; value: unknown }[]>([]);
    const [error, setError] = useState('');
    const [changed, setChanged] = useState(false);
    const queue = useRef<Promise<void>>(Promise.resolve());
    // Each change's place in the order it was made, and the last place given
    // out when a change last failed.
    const queued = useRef(0);
    const failedAt = useRef(0);
    const preferences = useMemo(() => pending.reduce<Preferences>((now, { key, value }) => Object.fromEntries([
        ...Object.entries(now).filter(([each]) => each !== key),
        ...(value === null ? [] : [[key, value]]),
    ]), stored), [stored, pending]);

    const change = useCallback((key: string, value: unknown) => {
        if (!sending) {
            return;
        }

        const entry = { key, value };
        const place = ++queued.current;

        setChanged(true);
        setPending(now => [...now, entry]);
        queue.current = queue.current.then(async () => {
            try {
                setStored(await api.setPreferences({ [key]: value }));
                // A change made before the failure does not clear its
                // message: the change that failed is still unsaved.
                if (place > failedAt.current) {
                    setError('');
                }
            }
            catch (failure) {
                failedAt.current = queued.current;
                setError(`Your preference was not saved: ${message(failure)}`);
            }
            finally {
                setPending(now => now.filter(each => each !== entry));
            }
        });
    }, [api, sending]);
    // Waits for every change sent so far.
    const flush = useCallback(() => queue.current, []);

    return { preferences, known: kept !== undefined || changed, change, error, flush };
}

// One thing this browser keeps for the user that waits to be anchored, as the
// settings page lists it.
// A move of the reader's that its chain has not anchored yet: an object the
// service held for them, handed over to `to`, which is `own` for their own key
// or the DID of a grant of theirs, with where that is in the reader's words.
// It is shown as done from when it is made, and kept in this browser, for each
// reader, until the indexer shows the object held there.
interface Moved {
    did: string;
    to: string;
    where: string;
}

const MOVED = 'memepool.moved.';

function movedIn(stored: string | null): Moved[] {
    try {
        const read = JSON.parse(stored ?? '[]');

        return Array.isArray(read)
            ? read.filter(each => each && typeof each === 'object' && typeof each.did === 'string' && typeof each.to === 'string')
                .map(each => ({ did: each.did, to: each.to, where: typeof each.where === 'string' ? each.where : 'elsewhere' }))
            : [];
    }
    catch {
        return [];
    }
}

function readMoved(reader: string): Moved[] {
    try {
        return movedIn(localStorage.getItem(MOVED + reader));
    }
    catch {
        return [];
    }
}

// The reader's objects being moved, each with where to, and how a move just
// made is kept. Nothing here offers to edit or withdraw one of them: the
// service is handing it to another holder.
// `ended` says a move has finished, which is when to ask whether what is
// pending has arrived.
const Moving = createContext<{ where: ReadonlyMap<string, string>; add: (moved: Moved[], ended?: boolean) => void }>({ where: new Map(), add: () => undefined });

// How many pending moves are read from the indexer at once.
const SETTLE_READS = 4;

// Whether the indexer shows an object held where a move sent it: under the
// grant moved to, or under no grant for the reader's own key.
const heldWhereMoved = (publication: Publication | undefined, to: string) =>
    publication?.memeplex !== undefined && (to === 'own' ? publication.memeplex.grant === undefined : publication.memeplex.grant === to);

// Where a destination is, in the reader's words.
function whereOf(destination: MoveDestination): string {
    if (destination.to === 'own') {
        return 'your own key';
    }
    if (destination.here) {
        const on = destination.registry ? ` on ${destination.registry}` : '';

        return `your grant to this site in force${on}`;
    }

    return `another site you have granted, ${short(destination.client ?? destination.to)}`;
}

// What becomes of what is moved, said before it is.
function afterMove(destination: MoveDestination): string {
    if (destination.to === 'own') {
        return 'Only your wallet can then edit or withdraw them. This site cannot.';
    }
    if (destination.here) {
        return 'This site can then edit and withdraw them again.';
    }

    return 'That site can then edit and withdraw them. This site cannot.';
}

// Why something was not moved, in the reader's words.
const NOT_MOVED: Record<MoveRefusal, string> = {
    registry: 'it is on another chain than that grant',
    feed: 'it is a published feed, which stays at this site',
    there: 'it is already held there',
    'not-held': 'this site does not hold it for you',
    unpublished: 'it will never be published',
    unattributed: 'its latest version will never count, so a move would not either',
    refused: 'the move was refused',
    failed: 'the node did not take the move; move again to try once more',
};

// A destination as it is offered: another site by its DID, and the address it
// says it is at, which is its own claim and is linked only as https.
function DestinationName({ destination }: { destination: MoveDestination }) {
    if (destination.to === 'own') {
        return <>Your own key</>;
    }
    if (destination.here) {
        return <>This site, under your grant in force{destination.registry && <span className="muted"> on {destination.registry}</span>}</>;
    }

    const site = destination.site?.startsWith('https://') ? destination.site : undefined;

    return (
        <>
            Another site you have granted: <span className="mono" title={destination.client}>{short(destination.client ?? '')}</span>
            {site && <> · Says it is at <a href={site} target="_blank" rel="noopener noreferrer">{site}</a></>}
            {destination.registry && <span className="muted"> on {destination.registry}</span>}
        </>
    );
}

// How many publications, in words.
const howMany = (count: number) => `${count} publication${count === 1 ? '' : 's'}`;

// Moves what the service holds for the reader, all of it or the one object
// `did`, to a destination they choose: it lists where it can go and how much
// would, asks them to confirm, then moves it in steps of as many as the
// service moves at once, and says what moved and what did not, and why. It
// can be run again, which moves what is left.
function Mover({ api, did, onMoved, onClose }: { api: Api; did?: string; onMoved: (moved: Moved[], ended?: boolean) => void; onClose?: () => void }) {
    // Undefined while it is read, null where it could not be.
    const [moves, setMoves] = useState<Moves | null | undefined>(undefined);
    const [readError, setReadError] = useState('');
    const [chosen, setChosen] = useState('');
    const [confirming, setConfirming] = useState(false);
    const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
    const [outcome, setOutcome] = useState<{ moved: number; where: string; not: { did: string; reason: MoveRefusal }[]; stopped?: string } | null>(null);
    const reads = useRef(0);

    const load = useCallback(async () => {
        const mine = reads.current += 1;

        try {
            const found = await api.moves(did);

            if (mine === reads.current) {
                setMoves(found);
                setReadError('');
            }
        }
        catch (failure) {
            if (mine === reads.current) {
                setMoves(null);
                setReadError(message(failure));
            }
        }
    }, [api, did]);

    useEffect(() => {
        load();

        return () => { reads.current += 1; };
    }, [load]);

    const destination = moves?.destinations.find(each => each.to === chosen);

    const run = async () => {
        if (!destination) {
            return;
        }

        const where = whereOf(destination);
        const all = destination.objects;
        const not = [...destination.left];
        let moved = 0;
        let stopped: string | undefined;

        setConfirming(false);
        setOutcome(null);
        setProgress({ done: 0, of: all.length });
        for (let start = 0; start < all.length; start += MOVE_LIMIT) {
            try {
                const results = await api.move(destination.to, all.slice(start, start + MOVE_LIMIT));
                const done = results.filter(each => each.moved);

                moved += done.length;
                not.push(...results.flatMap(each => (each.moved ? [] : [{ did: each.did, reason: each.reason ?? 'failed' }])));
                onMoved(done.map(each => ({ did: each.did, to: destination.to, where })));
                setProgress({ done: Math.min(start + MOVE_LIMIT, all.length), of: all.length });
            }
            catch (failure) {
                stopped = message(failure);
                break;
            }
        }

        onMoved([], true);
        setProgress(null);
        setOutcome({ moved, where, not, ...(stopped ? { stopped } : {}) });
        setChosen('');
        load();
    };

    const notMoved = outcome && (outcome.not.length > 0 || outcome.stopped) && (
        <>
            {outcome.stopped && <p role="alert" className="error">Moving stopped: {outcome.stopped}. Move again to continue with what is left.</p>}
            {outcome.not.length > 0 && (
                <>
                    <p>Not moved:</p>
                    <ul className="plain">
                        {outcome.not.map(each => <li key={each.did}><span className="mono" title={each.did}>{short(each.did)}</span>: {NOT_MOVED[each.reason]}</li>)}
                    </ul>
                </>
            )}
        </>
    );

    return (
        <div className="mover">
            {outcome && (
                <div role="status">
                    <p>{outcome.moved > 0 ? `Moved ${howMany(outcome.moved)} to ${outcome.where}. Each move waits to be anchored.` : 'Nothing was moved.'}</p>
                    {notMoved}
                </div>
            )}
            {progress && <p role="status">Moving… {progress.done} of {progress.of}</p>}
            {moves === undefined && !progress && <p className="muted">Reading what this site holds for you…</p>}
            {moves === null && (
                <>
                    <p role="alert" className="error">What this site holds for you could not be read: {readError}</p>
                    <p><button className="quiet" onClick={load}>Try again</button></p>
                </>
            )}
            {moves && !progress && moves.held === 0 && (
                <p className="muted">{did ? 'This site does not hold this publication for you, so it cannot move it.' : 'This site holds nothing of yours to move.'}</p>
            )}
            {moves && !progress && moves.held > 0 && (
                <>
                    {!did && <p>This site holds {howMany(moves.held)} of yours: posts, articles, papers, replies, boosts and tags.</p>}
                    {/* What no move can take is the same for every destination, so it is said once. Every list has the user's own key. */}
                    {(['unpublished', 'unattributed'] as const).map(reason => {
                        const count = moves.destinations[0]?.left.filter(left => left.reason === reason).length ?? 0;

                        return count > 0 && (
                            <p key={reason} className="muted note">
                                {reason === 'unpublished'
                                    ? `${howMany(count)} will never be published, so ${count === 1 ? 'it cannot' : 'they cannot'} move.`
                                    : `${howMany(count)} ${count === 1 ? 'has a latest version' : 'have latest versions'} that will never count, so a move would not count either.`}
                            </p>
                        );
                    })}
                    <fieldset>
                        <legend>Move to</legend>
                        {moves.destinations.map(each => (
                            <div key={each.to} className="destination">
                                <label className="inline">
                                    <input
                                        type="radio"
                                        name={`move-${did ?? 'all'}`}
                                        checked={chosen === each.to}
                                        disabled={each.objects.length === 0}
                                        onChange={() => { setChosen(each.to); setConfirming(false); }}
                                    />
                                    <span><DestinationName destination={each} /> <span className="muted">({each.objects.length > 0 ? `${howMany(each.objects.length)} to move` : 'nothing to move'})</span></span>
                                </label>
                                {each.left.some(left => left.reason === 'feed') && (
                                    <p className="muted note">Published feeds stay at this site. To take one down, withdraw it on its feed&apos;s page.</p>
                                )}
                                {each.left.some(left => left.reason === 'registry') && (
                                    <p className="muted note">{howMany(each.left.filter(left => left.reason === 'registry').length)} on another chain cannot move under this grant.</p>
                                )}
                            </div>
                        ))}
                    </fieldset>
                    {moves.unlisted && <p className="muted">Other sites you have granted could not be listed. Try again later.</p>}
                    {confirming && destination ? (
                        <div role="group" aria-label="Confirm the move">
                            <p>Move {howMany(destination.objects.length)} to {whereOf(destination)}? {afterMove(destination)}</p>
                            <button onClick={run}>Move</button>{' '}
                            <button className="quiet" onClick={() => setConfirming(false)}>Cancel</button>
                        </div>
                    ) : (
                        <p>
                            <button disabled={!destination || destination.objects.length === 0} onClick={() => setConfirming(true)}>Move…</button>
                            {onClose && <>{' '}<button className="quiet" onClick={onClose}>Close</button></>}
                        </p>
                    )}
                </>
            )}
            {moves && !progress && moves.held === 0 && onClose && <p><button className="quiet" onClick={onClose}>Close</button></p>}
        </div>
    );
}

interface KeptItem {
    key: string;
    what: string;
    stop: () => void;
}

// A short description of something waiting, from its words.
const gist = (words: string | undefined) => {
    const flat = (words ?? '').replace(/\s+/g, ' ').trim();

    return flat.length > 60 ? `${flat.slice(0, 60)}…` : flat;
};

function waitingWhat(each: Waiting): string {
    const kind = each.target ? (each.verdict !== undefined ? 'Review' : 'Reply') : each.paper ? 'Paper' : each.collection ? 'Collection' : each.title !== undefined ? 'Article' : 'Post';
    const words = gist(each.title ?? each.text);

    return [kind, words && `: ${words}`, each.failed && ' (not published)'].filter(Boolean).join('');
}

function pendingWhat(each: Pending): string {
    const made = each.boost ? (each.text !== undefined ? 'Quote post' : 'Boost') : each.tag === PINNED ? 'Pin to profile' : each.tag !== undefined ? `Tag ${each.tag}` : 'Response';

    return each.withdrawn
        ? `Taking back: ${each.what ?? made} on ${short(each.target)}`
        : `${made} on ${short(each.target)}`;
}

// The signed-in user's settings: who they are here, their grant, their feeds,
// how they read, what counts as unread, what this browser keeps for them, and
// the removal of what this site keeps about them.
function Settings({ api, me, now, feeds, site, unstored, preferences, onPreference, kept, onStopAll, onSignOut, onRemove, onMade, onMoved, onCheck }: {
    api: Api; me: Me; now: number; feeds: FeedControl; site: SiteDefaults;
    // Reads the user's grants from the service again.
    onCheck: () => Promise<boolean>;
    // Why the user's feeds could not be read.
    unstored?: string;
    preferences: Preferences;
    onPreference: (key: string, value: unknown) => void;
    kept: KeptItem[];
    onStopAll: () => void;
    onSignOut: () => void;
    // Removes what the site keeps about the user. Gives the published feeds
    // where the service refused for them, or why it failed.
    onRemove: () => Promise<PublishedOwn[] | string | undefined>;
    // Shows a feed just made.
    onMade: (did: string) => void;
    // Keeps the moves just made, which are shown as done.
    onMoved: (moved: Moved[], ended?: boolean) => void;
}) {
    const { load } = feeds;
    const [making, make] = useMaking(feeds, onMade);
    const [confirming, setConfirming] = useState(false);
    const [removing, setRemoving] = useState(false);
    const [refused, setRefused] = useState<PublishedOwn[]>([]);
    const [error, setError] = useState('');
    // Whether each feed is published is in its document, so each is read.
    const unread = feeds.list.filter(each => each.feed === undefined).map(each => each.did).join(' ');

    useEffect(() => {
        for (const each of unread ? unread.split(' ') : []) {
            load(each);
        }
    }, [unread, load]);

    // The user's feeds that are published, as their documents say. Where the
    // service refused for a feed whose document is not held, as it said.
    const published = [
        ...feeds.list.flatMap(each => (each.feed?.published ? [{ did: each.did, published: each.feed.published }] : [])),
        ...refused.filter(each => !feeds.list.some(held => held.did === each.did && held.feed)),
    ];
    const remove = async () => {
        setRemoving(true);
        setError('');

        const outcome = await onRemove();

        setRemoving(false);
        if (Array.isArray(outcome)) {
            setRefused(outcome);
            setConfirming(false);
            // The feeds changed elsewhere: each whose version changed is read again.
            feeds.refresh();
        }
        else if (outcome) {
            setError(`Nothing more was removed: ${outcome}`);
        }
    };

    return (
        <section className="settings">
            <h2>Settings</h2>

            <section className="card" aria-labelledby="settings-you">
                <h3 id="settings-you">You</h3>
                <p><Identity did={me.did} /></p>
                <p className="did"><span className="mono">{me.did}</span> <Copy text={me.did} label="Copy DID" unable={`Could not copy. The DID is ${me.did}`} /></p>
                <p className="muted">Your name, picture and address are part of your identity, and are changed in your wallet.</p>
                <p><button onClick={onSignOut}>Sign out</button></p>
            </section>

            {me.grant
                ? <Granted me={me} now={now} onCheck={onCheck} />
                : (
                    <section className="card" aria-labelledby="settings-grant">
                        <h3 id="settings-grant">Your grant</h3>
                        <p className="muted">You have no grant in force, so Memepool does not publish for you.</p>
                    </section>
                )}

            <section className="card" aria-labelledby="settings-feeds">
                <h3 id="settings-feeds">Your feeds</h3>
                {unstored && <p className="muted">Your feeds could not be read.</p>}
                {!unstored && feeds.list.length === 0 && <p className="muted">You have no feeds.</p>}
                {feeds.list.length > 0 && (
                    <ul className="plain">
                        {feeds.list.map(each => (
                            <li key={each.did}>
                                <a className="own" href={pathOf({ feed: each.did })}>{titleOf(each)}</a>
                                {feeds.current === each.did && <span className="muted"> (current)</span>}
                                {each.feed === null && <span className="muted"> could not be read</span>}
                                {each.feed?.published && <> · published at <a className="own" href={pathOf({ published: each.feed.published })}>its public address</a></>}
                            </li>
                        ))}
                    </ul>
                )}
                {!unstored && <p><button className="quiet" disabled={making} onClick={() => make(emptyFeed('New feed', site))}>New feed</button></p>}
            </section>

            <section className="card" aria-labelledby="settings-move">
                <h3 id="settings-move">Move my publications</h3>
                <p className="muted">
                    This site holds what you published through it, and only the holder can edit or withdraw a publication.
                    You can move what it holds to your own key, or to another site you have granted. A publication stays where it is
                    published and keeps its address; only who can change it moves.
                </p>
                <Mover api={api} onMoved={onMoved} />
            </section>

            <section className="card" aria-labelledby="settings-reading">
                <h3 id="settings-reading">Reading</h3>
                <fieldset>
                    <legend>Theme</legend>
                    {THEMES.map(([theme, label]) => (
                        <label key={theme} className="inline">
                            <input
                                type="radio"
                                name="theme"
                                checked={themeOf(preferences) === theme}
                                onChange={() => onPreference('theme', theme === 'system' ? null : theme)}
                            />
                            {label}
                        </label>
                    ))}
                </fieldset>
                <label className="inline">
                    <input
                        type="checkbox"
                        checked={preferences.onlyThisVersion === true}
                        onChange={event => onPreference('onlyThisVersion', event.target.checked ? true : null)}
                    />
                    Open a post showing only the responses to the version shown
                </label>
            </section>

            <section className="card" aria-labelledby="settings-notifications">
                <h3 id="settings-notifications">Notifications</h3>
                <p className="muted">What counts toward the unread count in the header. Every kind is still listed on the Notifications page.</p>
                <fieldset className="kinds">
                    <legend>Count as unread</legend>
                    {NOTICE_KINDS.map(([kind, label]) => (
                        <label key={kind} className="inline">
                            <input
                                type="checkbox"
                                checked={preferences[unreadKey(kind)] !== false}
                                onChange={event => onPreference(unreadKey(kind), event.target.checked ? null : false)}
                            />
                            {label}
                        </label>
                    ))}
                </fieldset>
            </section>

            <section className="card" aria-labelledby="settings-kept">
                <h3 id="settings-kept">Pending actions</h3>
                <p className="muted">
                    When you post, reply, boost, react or withdraw something, it takes some time to be anchored.
                    Until then, this browser shows it to you as done and lists it here.
                </p>
                <p className="muted">
                    If something stays here long after it should have been anchored, you can hide it.
                    Hiding only removes it from this browser. It does not cancel or withdraw anything that was sent to the node.
                </p>
                {kept.length === 0 ? <p className="muted">No pending actions.</p> : (
                    <>
                        <ul className="plain">
                            {kept.map(item => (
                                <li key={item.key}>
                                    {item.what}{' '}
                                    <button className="quiet" aria-label={`Hide ${item.what}`} onClick={item.stop}>Hide</button>
                                </li>
                            ))}
                        </ul>
                        <p><button className="quiet" onClick={onStopAll}>Hide all</button></p>
                    </>
                )}
            </section>

            <section className="card" aria-labelledby="settings-remove">
                <h3 id="settings-remove">Remove what this site keeps about you</h3>
                {published.length > 0 ? (
                    <>
                        <p>Some of your feeds are published. Withdraw each published feed on its feed&apos;s page first:</p>
                        <ul className="plain">
                            {published.map(each => (
                                <li key={each.did}>
                                    <a className="own" href={pathOf({ feed: each.did })}>{titleOf(feeds.list.find(held => held.did === each.did))}</a>
                                    {' '}· <a className="own" href={pathOf({ published: each.published })}>published feed</a>
                                </li>
                            ))}
                        </ul>
                    </>
                ) : confirming ? (
                    <div role="group" aria-label="Remove what this site keeps about you">
                        <p>This removes from this site:</p>
                        <ul>
                            <li>Your feeds{feeds.list.length > 0 ? `: ${feeds.list.map(titleOf).join(', ')}` : ''}</li>
                            <li>Your settings, including the preferences on this page</li>
                            <li>Which notifications and timeline posts you have seen</li>
                        </ul>
                        <p>
                            It does not touch what you published, which stays published, or your grant, which you revoke in your wallet.
                            You are then signed out, and what this browser keeps for you is cleared.
                        </p>
                        <button disabled={removing} onClick={remove}>{removing ? 'Removing…' : 'Remove'}</button>{' '}
                        <button className="quiet" disabled={removing} onClick={() => setConfirming(false)}>Cancel</button>
                    </div>
                ) : (
                    <p>
                        <button className="quiet" onClick={() => { setRefused([]); setConfirming(true); }}>Remove what this site keeps about you</button>
                    </p>
                )}
                {error && <p role="alert" className="error">{error}</p>}
            </section>
        </section>
    );
}

// The site's title, which links to the landing address from every page: a
// user's timeline, or what a visitor is shown first.
const Title = () => <h1><a className="own home" href={pathOf(null)}>Memepool</a></h1>;

// Someone who has not signed in, who reads what an address names and does
// nothing else: they are nobody, with no grant.
const VISITOR: Me = { did: '' };

type ReaderProps = {
    api: Api; me: Me; onCheck: () => Promise<boolean>; onSignedOut: () => void;
    // How a visitor signs in, from wherever they are.
    onSignedIn?: (did: string) => void; pollMs?: number;
    // The authors whose posts a visitor is shown where the address names
    // nothing. None where the site names a default feed.
    featured: string[];
    // The site's default labellers, or its default feed.
    site: SiteDefaults;
};

// The site's feed where the service can read through it, or undefined where
// the site names none or it cannot be read: not published, withdrawn, blocked,
// or the service did not answer.
const readableSiteFeed = async (api: Api, site: SiteDefaults): Promise<string | undefined> =>
    (site.feed && await api.published(site.feed).catch(() => undefined) ? site.feed : undefined);

// A visitor's pages, once it is known whether the site's feed can be read
// through. Until then nothing is read, so that nothing the feed hides is shown.
function Visiting(props: ReaderProps) {
    const { api, site } = props;
    const [readable, setReadable] = useState<{ feed?: string } | undefined>(site.feed ? undefined : {});

    useEffect(() => {
        let current = true;

        if (site.feed) {
            readableSiteFeed(api, site).then(feed => { if (current) setReadable({ feed }); });
        }

        return () => { current = false; };
    }, [api, site]);

    if (!readable) {
        return <main><Title /><p className="muted">Loading…</p></main>;
    }

    return <Reader {...props} siteReads={readable.feed} />;
}

// A signed-in user's pages, once what the service keeps of them has been read.
// Where it cannot be read, the pages say so and read as a visitor's do, with
// the user's own posts for a timeline.
function Signed(props: ReaderProps) {
    const { api, me, site } = props;
    const [kept, setKept] = useState<{ found?: Kept; failure?: string; siteReads?: string } | undefined>(undefined);

    useEffect(() => {
        let current = true;

        keptFor(api, me.did, site).then(
            found => { if (current) setKept({ found }); },
            async failure => {
                const siteReads = await readableSiteFeed(api, site);

                if (current) setKept({ failure: message(failure), siteReads });
            },
        );

        return () => { current = false; };
    }, [api, me.did, site]);

    if (!kept) {
        return <main><Title /><p className="muted">Loading…</p></main>;
    }

    return <Reader {...props} stored={kept.found} unstored={kept.failure} siteReads={kept.siteReads} />;
}

// Gives the browser tab the title of what is shown, as the service writes it
// into the head of the page at that address, whenever the address changes,
// by a click or by Back and Forward. Until what the address names has been
// read, including while a publication an address names is read with the last
// page still shown (`arriving`), the tab shows the site's name, not the last
// page's title. The page the browser loaded keeps the service's title until
// what its address names is known: on the first renders `address` is made
// from state that the address has not been read into yet, so it is only
// taken as that page's once it names the same route. Going anywhere else
// before then ends the wait.
// A publication is the one open where it is that one, and otherwise read as
// the pages read it; a name is asked of the service, which gives none for a
// blocked author; a published feed is what its page read (`feedRead`).
function useTabTitle(address: string, arriving: boolean, open: Publication | null, api: Api, feedRead: { did: string; found: PublishedFeed | null } | null): void {
    const people = useContext(People);
    const loadedAt = useRef<string | null>(window.location.pathname + window.location.search);
    const [known, setKnown] = useState<{ address: string; about?: About } | null>(null);
    const route = useMemo(() => {
        const at = new URL(address, window.location.origin);

        return routeOf({ pathname: at.pathname, search: at.search });
    }, [address]);
    const described = route && 'publication' in route ? route.reply ?? route.publication : null;
    const shown = open?.did === described ? open : null;
    const author = route && 'author' in route ? route.author : null;

    useEffect(() => {
        let current = true;
        const settle = (about?: About) => {
            if (current) {
                setKnown({ address, about });
            }
        };

        if (described) {
            (shown ? Promise.resolve(shown) : api.publication(described)).then(async found => {
                const object = found?.state === 'published' ? found.memeplex : undefined;

                if (!object) {
                    settle();
                    return;
                }

                const person = plain(object.title) ? {} : await people?.(object.author).catch(() => ({}));

                settle({ title: object.title, name: person?.name });
            }, () => settle());
        }
        else if (author) {
            (people?.(author) ?? Promise.resolve({} as Person)).then(person => settle({ name: person.name }), () => settle({}));
        }

        return () => { current = false; };
    }, [address, described, shown, author, api, people]);

    const feed = route && 'published' in route ? route.published : null;
    const about = feed
        ? (feedRead?.did === feed && feedRead.found ? { title: feedRead.found.title } : undefined)
        : known?.address === address ? known.about : undefined;
    const waiting = arriving || (feed ? feedRead?.did !== feed : (described !== null || author !== null) && known?.address !== address);
    const title = waiting ? SITE : tabTitle(route, about);

    useEffect(() => {
        const loaded = loadedAt.current;

        if (loaded !== null) {
            const sameRoute = (one: string, other: string) => {
                const [a, b] = [one, other].map(each => new URL(each, window.location.origin));

                return JSON.stringify(routeOf(a)) === JSON.stringify(routeOf(b));
            };

            if (!sameRoute(window.location.pathname + window.location.search, loaded)) {
                loadedAt.current = null;
            }
            else if (!sameRoute(address, loaded) || waiting) {
                return;
            }
            else {
                loadedAt.current = null;
            }
        }
        document.title = title;
    }, [address, title, waiting]);
}

function Reader({ api: base, me, onCheck, onSignedOut, onSignedIn, pollMs, featured, site, siteReads, stored, unstored }: ReaderProps & {
    // What the service keeps of a signed-in user: their feeds and seen state.
    stored?: Kept;
    // Why that could not be read.
    unstored?: string;
    // The site's feed, where it can be read through: what someone with no
    // feed of their own reads through.
    siteReads?: string;
}) {
    const visitor = me === VISITOR;
    const feeds = useFeeds(base, stored?.feeds);
    // The user's preferences, which a visitor has none of.
    const { preferences, known: preferencesKnown, change: prefer, error: preferenceError, flush: flushPreferences } = usePreferences(base, stored?.preferences, !visitor);
    // What the user has written and not published.
    const drafts = useDrafts(me.did, stored?.drafts, !visitor);
    const theme = themeOf(preferences);

    // The theme the user chose, once it is known. Until then the copy this
    // browser keeps, which index.html applied, stays.
    useLayoutEffect(() => {
        if (preferencesKnown) {
            applyTheme(theme);
        }
    }, [preferencesKnown, theme]);
    // The time the user's grants are shown against.
    const grantNow = useGrantClock(me, onCheck);
    // The published feed whose page is shown, and the published feed what is
    // shown is read through: its page, and a publication opened from it.
    const [publishedPage, setPublishedPage] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'published' in route ? route.published : null;
    });
    const [readingFeed, setReadingFeed] = useState(publishedPage);
    // The tab of the published feed's page that is shown.
    const [publishedList, setPublishedList] = useState<Tab>(() => {
        const route = routeOf(window.location);

        return route !== null && 'published' in route ? route.list ?? 'posts' : 'posts';
    });
    // Another browser's changes to the feeds are taken up with the unread count.
    const refreshFeeds = stored ? feeds.refresh : undefined;
    const doc = feeds.doc;
    // A visitor's labellers are the site's. A signed-in user's are their current feed's.
    const labellers = doc ? doc.labellers : site.labellers;
    // What the feeds' lists are made of: each change to a feed makes a new
    // `api`, so what is shown is read again, and the revisions kept for the
    // feed are kept for this scope alone. Every feed counts, by its DID and
    // version, since the current feed may include it, and a version is the
    // same for two feeds with the same document.
    // The published feeds the current feed includes count too, from the
    // second version of each that is read: the first is the one the page was
    // read with, and taking it in would read everything shown again.
    const publishedIncluded = feeds.current ? publishedIncludes(feeds.list, feeds.current) : [];
    const { read: includedPublished, again: readPublishedAgain } = usePublished(base, publishedIncluded);
    const firstVersions = useRef(new Map<string, string>());
    const changedVersions = publishedIncluded.map(did => {
        const version = includedPublished[did]?.version;

        if (version === undefined) {
            return '';
        }
        if (!firstVersions.current.has(did)) {
            firstVersions.current.set(did, version);
        }
        return firstVersions.current.get(did) === version ? '' : [did, version].join(' ');
    }).filter(Boolean);
    const feedScope = [feeds.revision, ...feeds.list.map(each => [each.did, each.version].join(' ')), ...changedVersions].join(' ');
    const current = feeds.current;
    // A signed-in user reads through their current feed, and is read again
    // whenever the feed changes. A visitor reads through the site's feed, or
    // where there is none to read through, the indexer, with the site's
    // labellers.
    const home = useMemo(
        () => (current
            ? base.through(current, feedScope)
            : siteReads ? base.through(siteReads)
                : site.labellers.length > 0 ? base.labelledBy(site.labellers, DEFAULT_HIDE_LABELS) : base),
        [base, current, feedScope, site, siteReads],
    );
    // What is opened from a published feed's page is read through that feed.
    const api = useMemo(() => (readingFeed ? base.through(readingFeed) : home), [base, home, readingFeed]);
    const follows = doc?.follows ?? [];
    // The feed the user reads through, if any.
    const through = feeds.current;
    // Which notifications and timeline posts the user has seen.
    const { notifications: seen, markNotifications: markSeen, seeTimeline, firstVisit, seeAside, refresh: refreshSeen, flush: flushSeen } = useSeen(base, stored?.seen, me.did);
    const trustLabeller = (did: string, on: boolean) => {
        if (feeds.current) {
            feeds.change(feeds.current, now => (on
                ? (now.labellers.includes(did) ? now : { ...now, labellers: [...now.labellers, did] })
                : { ...now, labellers: without(now.labellers, did) }));
        }
    };
    const reading = useMemo(() => ({ at: api.revision, now: api.publication, body: api.body }), [api]);
    const naming = useMemo(() => namesOf(api.publication), [api]);
    // Whether a visitor has asked to sign in, from something they are reading.
    const [signing, setSigning] = useState(false);
    // A sign-in that has been started is kept wherever the visitor goes.
    const started = useCallback(() => setSigning(true), []);
    // Whether a publication an address names is being read, with nothing to show yet.
    const [arriving, setArriving] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'publication' in route;
    });
    // Whether the page on getting a wallet is shown, in place of anything else.
    const [guide, setGuide] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'wallet' in route;
    });
    // Whether the notifications page is shown in place of the timeline, and a
    // counter bumped when the header link is followed, so that following it
    // while the page is shown refetches the list.
    const [notifying, setNotifying] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'notifications' in route;
    });
    const [notified, setNotified] = useState(0);
    // Whether the admin page is shown in place of the timeline.
    const [adminPage, setAdminPage] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'admin' in route;
    });
    // The site's block lists, for an admin.
    const siteBlocklists = useSiteBlocklists(base, Boolean(me.admin));
    // Whether the settings page is shown in place of the timeline.
    const [settingsShown, setSettingsShown] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'settings' in route;
    });
    // Whether the page of what the user saved is shown in place of the timeline.
    const [savedShown, setSavedShown] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'saved' in route;
    });
    const saving = useSaving(base, !visitor);
    // The search page or a tag's page, where one is shown in place of the timeline.
    const [finding, setFinding] = useState<FindRoute | null>(() => {
        const route = routeOf(window.location);

        return route !== null && ('search' in route || 'tag' in route) ? route : null;
    });
    // The feed whose page is shown, in place of the timeline.
    const [feedPage, setFeedPage] = useState(() => {
        const route = routeOf(window.location);

        return route !== null && 'feed' in route ? route.feed : null;
    });
    // Blocking an author adds them to the current feed's hides.
    const { change: changeFeed, current: currentFeed } = feeds;
    const block = useCallback((did: string, on: boolean) => {
        if (currentFeed && FEED_DID.test(did) && did !== me.did) {
            changeFeed(currentFeed, now => (on
                ? (now.hides.includes(did) ? now : { ...now, hides: [...now.hides, did] })
                : { ...now, hides: without(now.hides, did) }));
        }
    }, [changeFeed, currentFeed, me.did]);
    // The current feed and the feeds it includes, which is where an author is
    // blocked: the user's own, where they can unblock them, and published ones.
    const currentHeld = feeds.list.filter(each => each.did === feeds.current);
    const blockedIn = (did: string) => [...currentHeld, ...(feeds.current ? includedBy(feeds.list, feeds.current) : [])]
        .filter(each => each.feed?.hides.includes(did));
    const blockedInPublished = (did: string) => publishedIncluded
        .flatMap(each => (includedPublished[each]?.hides.includes(did) ? [publishedSource(includedPublished[each]!)] : []));
    const [timeline, setTimeline] = useState<Publication[] | null>(null);
    // How many publications the indexer has given, which is where its next page
    // starts, and how many it has in all. Neither is the number shown: a
    // publication that arrives between two reads is given twice and shown once.
    const [fetched, setFetched] = useState(0);
    const [total, setTotal] = useState(0);
    const reads = useRef(0);
    const [waiting, setWaiting] = useState<Waiting[]>(() => readWaiting(me.did));
    const dismiss = useCallback((did: string) => setWaiting(current => current.filter(each => each.did !== did)), []);
    // Whether the reader is writing an article, which has a form of its own.
    const [writing, setWriting] = useState<false | 'article' | 'paper'>(false);
    // Whether the reader is making a collection, on their own Collections tab.
    const [collecting, setCollecting] = useState(false);
    // What the composer was opened with from a publication's menu: the
    // relation to the version shown, and, for a retraction, that its text is
    // the reason. `n` counts the times, so that each opens a new composer.
    const [drafting, setDrafting] = useState<{ relations: RelationEntry[]; retraction: boolean; n: number; origin: DraftOrigin } | null>(null);
    const [open, setOpened] = useState<Publication | null>(null);
    // The reply the open thread was opened at. It applies only while that root is open.
    const [focus, setFocus] = useState<{ root: string; reply: string } | null>(null);
    // The publication the reader asked to reply to from a list, each time they asked (`n`).
    const [replyTo, setReplyTo] = useState<{ of: string; n: number } | null>(null);
    const marked = focus && open?.did === focus.root ? focus : null;
    // The publication whose boosts are listed in place of its thread, and the
    // version they are of where the count it was opened from was of one version.
    const [boostsOf, setBoostsOf] = useState<{ of: string; version?: string; shown?: Publication } | null>(null);
    const listingBoosts = boostsOf !== null && boostsOf.of === open?.did ? boostsOf : null;
    // The publication whose list of what states a relation to it is shown in place of its thread.
    const [relatedOf, setRelatedOf] = useState<{ of: string; shown?: Publication } | null>(null);
    const listingRelated = relatedOf !== null && relatedOf.of === open?.did ? relatedOf : null;
    const listingInstead = Boolean(listingBoosts || listingRelated);

    // The thread is hidden while one of those lists is shown, so a recording in it stops.
    useEffect(() => {
        if (listingInstead) {
            pausePlaying();
        }
    }, [listingInstead]);
    // The version of the open publication that a link asked to show. A link
    // says it (`askedVersion`) before the pages follow it, and the version is
    // kept for the publication the address then opens.
    const askedVersion = useRef<{ of: string; version: string } | null>(null);
    const [atVersion, setAtVersion] = useState<{ of: string; version: string; n: number } | null>(null);
    // The collection the address said the publication `of` is read as part
    // of. It applies only while that publication is open: one opened any other
    // way is read by itself.
    const [walkingOf, setWalkingOf] = useState<{ of: string; within: string } | null>(null);
    const walking = walkingOf && walkingOf.of === open?.did ? walkingOf.within : undefined;
    const showVersion = useCallback((did: string, version: string) => { askedVersion.current = { of: did, version }; }, []);
    // Opens a publication by itself: at no reply, at its latest version, and
    // with its thread, not one of its lists.
    const setOpen = useCallback((publication: Publication | null) => {
        setOpened(publication);
        // Only an address with `/in/` starts a walk.
        setWalkingOf(null);
        setFocus(null);
        setBoostsOf(null);
        setRelatedOf(null);
        setAtVersion(null);
    }, []);
    // The author whose posts alone are shown, where the reader went to one,
    // and whether it is the author's replies that are shown in their place. A
    // reply is part of a conversation: the reader's timeline has none, and an
    // author's are listed apart from the author's posts.
    const [author, setAuthor] = useState<string | null>(null);
    const [listing, setListing] = useState<Listing>('posts');
    // How many times the timeline has been read from its start.
    const [refreshes, setRefreshes] = useState(0);
    // The published feeds the current feed includes are read again with the
    // timeline, so that the note on who they block follows them.
    const publishedKey = publishedIncluded.join(' ');

    useEffect(() => {
        if (refreshes > 0) {
            for (const each of publishedKey ? publishedKey.split(' ') : []) {
                readPublishedAgain(each);
            }
        }
    }, [refreshes, publishedKey, readPublishedAgain]);
    const [error, setError] = useState('');
    // The posts on the home timeline that are marked new, and their count.
    const [fresh, setFresh] = useState<Fresh>(NOTHING_NEW);
    // The count of new publications on each of the home timeline's other tabs.
    const [aside, setAside] = useState<Partial<Record<Tab, string>>>({});
    // Whether each timeline tab's first page, as last read, has anything on
    // it. The landing section is shown while any tab has something.
    const [filled, setFilled] = useState<Partial<Record<Tab, boolean>>>({});
    // Counts reads of the timeline from its start, which the reads of the
    // other tabs' first pages belong to. Reading an older page does not count.
    const firstReads = useRef(0);
    // The home timeline's last first page, until it has been shown and
    // compared with the seen state.
    const unmarked = useRef<{ posts: Publication[]; full: boolean; first: boolean } | null>(null);

    // Reads the timeline from its start, or the page after what has been given.
    // A read that another has followed, or that the reader's follows have
    // changed under, is dropped: its answer is to a question no longer asked.
    const loadTimeline = useCallback(async (older?: { shown: Publication[]; from: number }) => {
        const mine = reads.current += 1;

        if (!older) {
            unmarked.current = null;
        }

        // A visitor has no timeline: they follow nobody the service knows of.
        // Where the address names nothing they are shown the timeline through
        // the site's feed in its place, or the site's featured authors, or
        // nothing where the site names neither.
        if (visitor && !author && !siteReads && featured.length === 0) {
            setTimeline([]);
            return;
        }

        // A signed-in user's timeline is their feed's.
        const authors = author ? [author] : visitor ? (siteReads ? null : featured) : through ? null : [me.did];

        // The first pages of a timeline's other tabs are read beside the first
        // page of the one shown: for a signed-in user, for the counts of new
        // publications on their tabs, and for a visitor, to tell whether the
        // landing section has anything to show. One that cannot be read keeps
        // its count, and counts as empty for a visitor.
        const first = !author && !visitor && !older && firstVisit();

        if (!author && !older) {
            const generation = firstReads.current += 1;

            if (!visitor) {
                // The tab shown has its count in its heading.
                setAside(had => ({ ...had, [listing]: '' }));
            }
            for (const tab of TABS.filter(each => each !== listing)) {
                api.timeline(authors, 0, ...kindsOf(tab)).then(other => {
                    if (generation === firstReads.current) {
                        setFilled(had => ({ ...had, [tab]: other.publications.length > 0 || other.total > 0 }));
                        if (!visitor) {
                            const { count } = seeAside(other.publications, other.publications.length >= TIMELINE_PAGE, first);

                            setAside(had => ({ ...had, [tab]: count }));
                        }
                    }
                }, () => {
                    if (generation === firstReads.current) {
                        setFilled(had => ({ ...had, [tab]: false }));
                    }
                });
            }
        }

        try {
            // An author's published feeds and collections are listed by the indexer, and no feed applies to them.
            // An author's posts, articles, papers and replies are each listed
            // apart, as a timeline's posts, articles and papers are.
            const page: { total: number; publications: Publication[]; read?: number } = author && listing === 'feeds'
                ? await base.feedsBy(author, older?.from ?? 0)
                : author && listing === 'collections'
                    ? await base.collectionsBy(author, older?.from ?? 0)
                    : await api.timeline(authors, older?.from ?? 0, ...kindsOf(listing));

            if (mine !== reads.current) {
                return;
            }

            const known = new Set(older?.shown.map(each => each.did));
            const read = [...older?.shown ?? [], ...page.publications.filter(each => !known.has(each.did))];
            const shown = new Set(read.map(each => each.did));

            setTimeline(read);
            if (!older) {
                setRefreshes(count => count + 1);
            }
            if (!author && !older) {
                setFilled(had => ({ ...had, [listing]: page.publications.length > 0 || page.total > 0 }));
            }
            if (!author && !visitor && !older) {
                unmarked.current = { posts: page.publications, full: page.publications.length >= TIMELINE_PAGE, first };
            }
            else if (!author && !visitor) {
                seeTimeline(page.publications, false);
            }
            setFetched((older?.from ?? 0) + (page.read ?? page.publications.length));
            setTotal(page.total);
            // Once the indexer shows an object, it is a publication.
            setWaiting(current => current.filter(each => !shown.has(each.did)));
            setError('');
        }
        catch (failure) {
            // What the site features is left out where it cannot be read. An
            // older page that cannot be read leaves what is shown as it is.
            if (mine === reads.current && visitor && !author) {
                setTimeline(older?.shown ?? []);
                if (!older) {
                    setFilled(had => ({ ...had, [listing]: false }));
                    setFetched(0);
                    setTotal(0);
                }
            }
            else if (mine === reads.current) {
                setError(message(failure));
            }
        }
    }, [api, base, me.did, visitor, featured, siteReads, through, author, listing, seeTimeline, firstVisit, seeAside]);

    useEffect(() => {
        loadTimeline();

        return () => {
            reads.current += 1;
            firstReads.current += 1;
        };
    }, [loadTimeline]);

    // A first page is marked when the home timeline is first on screen with
    // it, which may be after it was read under another view. The "New"
    // markers last until the user leaves the timeline. A layout effect, so
    // that the page is never painted without its markers.
    const onTimeline = !visitor && !author && !guide && !open && !notifying && !settingsShown && !savedShown && !adminPage && !arriving && !feedPage && !publishedPage
        && !finding;

    useLayoutEffect(() => {
        if (!onTimeline) {
            setFresh(NOTHING_NEW);
        }
        else if (unmarked.current) {
            setFresh(seeTimeline(unmarked.current.posts, unmarked.current.full, unmarked.current.first));
            unmarked.current = null;
        }
    }, [onTimeline, refreshes, seeTimeline]);

    // What is shown has an address, which is kept as the reader goes from one
    // thing to another, so that the address bar always holds a link to what is
    // on the page and the browser's back button goes to what was shown before.
    const address = pathOf(guide
        ? { wallet: true }
        : open?.did ? { publication: open.did, ...(listingBoosts ? { boosts: true as const } : listingRelated ? { related: true as const } : marked ? { reply: marked.reply } : walking ? { within: walking } : {}) } : finding ? finding : feedPage ? { feed: feedPage } : publishedPage ? { published: publishedPage, list: publishedList } : notifying ? { notifications: true } : settingsShown ? { settings: true } : savedShown ? { saved: true } : adminPage ? { admin: true } : author ? { author, list: listing } : listing === 'articles' || listing === 'papers' ? { timeline: listing } : null);
    const addressed = useRef(address);
    // What the published feed whose page is shown was read as, for the tab's title.
    // Each time a published feed's page is shown is a visit of its own, and
    // only a read made during the current visit counts, so that coming back
    // to a feed does not show what an earlier visit read.
    const feedVisit = useMemo(() => ({ did: publishedPage }), [publishedPage]);
    const [feedRead, setFeedRead] = useState<{ visit: object; did: string; found: PublishedFeed | null } | null>(null);

    useTabTitle(address, arriving, open, api, feedRead?.visit === feedVisit ? feedRead : null);
    // Counts the times the reader has gone somewhere, by an address or within
    // the pages, so that a publication an earlier address named is not shown
    // once the reader has gone elsewhere.
    const arrivals = useRef(0);
    // Why an address the reader followed shows nothing. It is apart from a
    // failure to read the list, which a later read of the list clears.
    const [lost, setLost] = useState('');
    const gone = useCallback(() => arrivals.current, []);
    // What the reader's responses are that wait to be anchored, as this browser keeps them.
    const [pendings, setPendings] = useState(() => readPending(me.did));
    const change = useCallback((changing: (all: Pending[]) => Pending[]) => {
        try {
            const next = changing(pendingIn(localStorage.getItem(PENDING + me.did)));

            localStorage.setItem(PENDING + me.did, JSON.stringify(next));
            setPendings(next);
        }
        catch {
            // A browser that keeps nothing still shows what waits, until the page is left.
            setPendings(current => changing(current));
        }
    }, [me.did]);
    const responding = useMemo(() => ({ all: pendings, change }), [pendings, change]);
    // The reader's pins, read again with the timeline.
    const pinning = usePins(api, me, responding, refreshes);
    // What the reader has withdrawn, whichever post it was of, and the
    // responses they took back, that may be shown until the indexer agrees,
    // which are as long as this browser keeps them.
    const [taken, setTaken] = useState<ReadonlySet<string>>(() => new Set(readWithdrawn(me.did)));
    // Each change is made to what this browser keeps, which another page of
    // the reader's may have added to, as it is of their responses.
    const keepTaken = useCallback((changing: (all: string[]) => string[]) => {
        try {
            const next = changing(withdrawnIn(localStorage.getItem(WITHDRAWN + me.did)));

            localStorage.setItem(WITHDRAWN + me.did, JSON.stringify(next));
            setTaken(new Set(next));
        }
        catch {
            // A browser that keeps nothing still shows what was withdrawn, until the page is left.
            setTaken(current => new Set(changing([...current])));
        }
    }, [me.did]);
    // The withdrawals the indexer has been seen to show, which are no longer
    // kept and stay withdrawn while the page is open, whatever was read of
    // them before. A page read anew reads them from the indexer.
    const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
    const settle = useCallback((dids: string[]) => setSettled(had => new Set([...had, ...dids])), []);
    const withdrawals = useMemo(() => ({
        dids: new Set([...taken, ...settled, ...pendings.filter(each => each.withdrawn).map(each => each.did)]) as ReadonlySet<string>,
        add: (did: string) => keepTaken(all => (all.includes(did) ? all : [...all, did])),
        settle,
    }), [taken, settled, pendings, keepTaken, settle]);
    // What is kept of the reader's withdrawals as this page last had it, for
    // telling what another page has since put away.
    const holding = useRef({ taken, tookBack: pendings.filter(each => each.withdrawn).map(each => each.did) });

    holding.current = { taken, tookBack: pendings.filter(each => each.withdrawn).map(each => each.did) };

    // The reader's moves that wait to be anchored, as this browser keeps them.
    // Each change is made to what this browser keeps, as with withdrawals.
    const [moved, setMoved] = useState<Moved[]>(() => readMoved(me.did));
    const keepMoved = useCallback((changing: (all: Moved[]) => Moved[]) => {
        try {
            const next = changing(movedIn(localStorage.getItem(MOVED + me.did)));

            localStorage.setItem(MOVED + me.did, JSON.stringify(next));
            setMoved(next);
        }
        catch {
            // A browser that keeps nothing still shows what was moved, until the page is left.
            setMoved(current => changing(current));
        }
    }, [me.did]);
    // Each ask is a check of whether the pending moves have arrived.
    const [settleAsks, setSettleAsks] = useState(0);
    const movedNow = useRef(moved);

    movedNow.current = moved;
    const moving = useMemo(() => ({
        where: new Map(moved.map(each => [each.did, each.where])) as ReadonlyMap<string, string>,
        add: (made: Moved[], ended?: boolean) => {
            if (made.length > 0) {
                keepMoved(all => [...all.filter(each => !made.some(one => one.did === each.did)), ...made]);
            }
            if (ended) {
                setSettleAsks(count => count + 1);
            }
        },
    }), [moved, keepMoved]);
    // The moved objects that the indexer shows held where they were moved,
    // read a few at a time.
    const arrivedOf = useCallback(async (asked: Moved[]): Promise<Publication[]> => {
        const found: Publication[] = [];

        for (let start = 0; start < asked.length; start += SETTLE_READS) {
            const part = asked.slice(start, start + SETTLE_READS);
            const read = await Promise.all(part.map(each => base.publication(each.did).catch(() => undefined)));

            part.forEach((each, at) => {
                if (heldWhereMoved(read[at], each.to)) {
                    found.push(read[at]!);
                }
            });
        }

        return found;
    }, [base]);
    // The open publication is shown as the indexer has it after its move, so
    // that who may change it follows the holder it was moved to.
    const showArrived = useCallback((found: Publication[]) => {
        setOpened(shown => found.find(each => each.did !== undefined && each.did === shown?.did) ?? shown);
    }, []);

    // Which notifications the user has seen, and the first page of activity
    // the header's unread count is computed from.
    const [firstPage, setFirstPage] = useState<Publication[]>([]);
    // Counts first-page reads, so that a slower, older one does not replace a newer one.
    const activityReads = useRef(0);
    const shownNotifications = useCallback((entries: Publication[], first: boolean) => {
        if (first) {
            activityReads.current += 1;
            setFirstPage(entries);
        }
        markSeen(entries);
    }, [markSeen]);

    // The unread count is fetched on load, when the user returns to the tab,
    // and every two minutes while the tab is visible.
    useEffect(() => {
        if (visitor) {
            return undefined;
        }

        const fetchFirstPage = async () => {
            const mine = activityReads.current += 1;

            try {
                const page = await home.activity(me.did);

                if (mine === activityReads.current) {
                    setFirstPage(page.publications);
                }
            }
            catch {
                // The count stays as it was until a later fetch succeeds.
            }
        };
        const back = () => {
            if (document.visibilityState === 'visible') {
                fetchFirstPage();
                refreshSeen().catch(() => undefined);
                refreshFeeds?.();
                setSettleAsks(count => count + 1);
            }
        };
        const timer = setInterval(back, ACTIVITY_POLL_MS);

        fetchFirstPage();
        document.addEventListener('visibilitychange', back);

        return () => {
            activityReads.current += 1;
            clearInterval(timer);
            document.removeEventListener('visibilitychange', back);
        };
    }, [home, me.did, visitor, refreshSeen, refreshFeeds]);

    const quiet = useMemo(() => quietKinds(preferences), [preferences]);
    const unread = useMemo(() => unreadCount(firstPage, seen, me.did, quiet), [firstPage, seen, me.did, quiet]);

    // A publication opened from anywhere is shown in place of a feed's page.
    useLayoutEffect(() => {
        if (open) {
            setFeedPage(null);
        }
    }, [open]);

    // A list of boosts is of the publication it was opened from: once another
    // publication is open, or none, it is closed.
    useLayoutEffect(() => {
        if (boostsOf && boostsOf.of !== open?.did) {
            setBoostsOf(null);
        }
        if (relatedOf && relatedOf.of !== open?.did) {
            setRelatedOf(null);
        }
    }, [boostsOf, relatedOf, open?.did]);

    // Before anything else can happen: were it left for later, the reader
    // going back in between would have the address of what was shown put
    // over the one they went back to.
    useLayoutEffect(() => {
        if (address === addressed.current) {
            return;
        }
        addressed.current = address;
        arrivals.current += 1;
        setLost('');
        setArriving(false);
        if (address !== window.location.pathname + (address.includes('?') ? window.location.search : '')) {
            window.history.pushState(null, '', address);
        }
    }, [address]);

    // What is shown as it is at this moment, for what follows an address: it
    // is asked when the reader goes somewhere, which may be before the pages
    // have taken note of the last place they went.
    const shown = useRef({ open, marked, author, listing, loadTimeline });

    shown.current = { open, marked, author, listing, loadTimeline };

    // Shows what the address names: at the start, which is how a link given by
    // someone else is followed, and whenever the reader goes back or forward
    // or follows a link within the pages. A publication is read from the
    // indexer first, and what is shown stays until it has answered.
    const arrive = useCallback(async () => {
        const mine = arrivals.current += 1;
        const route = routeOf(window.location);
        // The version a link that was followed asked to show, which applies to the publication it names.
        const asked = askedVersion.current;

        askedVersion.current = null;
        const version = (did: string) => (asked && route && 'publication' in route && asked.of === route.publication
            ? { of: did, version: asked.version, n: mine }
            : null);
        // Shows a list: an author's, or the reader's timeline.
        const list = (to: string | null, listed: Listing) => {
            const now = shown.current;

            setFeedPage(null);
            setPublishedPage(null);

            if (to !== now.author || listed !== now.listing) {
                setTimeline(null);
                setFetched(0);
                setTotal(0);
                setWriting(false);
                setAuthor(to);
                setListing(listed);
            }
            else if (now.open) {
                now.loadTimeline();
            }
            setOpen(null);
        };

        setLost('');
        // A publication opened from a published feed's page is read through
        // that feed; anything else is read as the user reads.
        if (!route || !('publication' in route)) {
            setReadingFeed(route && 'published' in route ? route.published : null);
        }
        // The search page and a tag's page. Anything else but a publication,
        // which is shown over them until it is closed, puts them away.
        if (route && ('search' in route || 'tag' in route)) {
            setArriving(false);
            setGuide(false);
            setNotifying(false);
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(false);
            setOpen(null);
            setFeedPage(null);
            setPublishedPage(null);
            setFinding(route);
            return;
        }
        if (!route || !('publication' in route)) {
            setFinding(null);
        }
        if (route && 'wallet' in route) {
            setArriving(false);
            setGuide(true);
            return;
        }
        if (route && 'admin' in route) {
            setArriving(false);
            setGuide(false);
            setNotifying(false);
            setOpen(null);
            setFeedPage(null);
            setPublishedPage(null);
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(true);
            return;
        }
        if (route && 'feed' in route) {
            setArriving(false);
            setGuide(false);
            setNotifying(false);
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(false);
            setOpen(null);
            setPublishedPage(null);
            setFeedPage(route.feed);
            return;
        }
        if (route && 'published' in route) {
            setArriving(false);
            setGuide(false);
            setNotifying(false);
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(false);
            setOpen(null);
            setFeedPage(null);
            setPublishedPage(route.published);
            setPublishedList(route.list ?? 'posts');
            return;
        }
        // A feed's page stays shown until what replaces it is: a list here,
        // or a publication once it has been read.
        if (route && 'notifications' in route) {
            setArriving(false);
            setGuide(false);
            // Clears any author page, so the timeline underneath is the user's
            // own, or what the site shows a visitor.
            list(null, 'posts');
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(false);
            setNotifying(true);
            return;
        }
        if (route && 'settings' in route) {
            setArriving(false);
            setGuide(false);
            list(null, 'posts');
            setNotifying(false);
            setAdminPage(false);
            setSavedShown(false);
            setSettingsShown(true);
            return;
        }
        if (route && 'saved' in route) {
            setArriving(false);
            setGuide(false);
            list(null, 'posts');
            setNotifying(false);
            setAdminPage(false);
            setSettingsShown(false);
            setSavedShown(true);
            return;
        }
        // The page on getting a wallet is put away with what is shown in its
        // place, and not before: a publication is shown once it is read.
        if (!route || !('publication' in route)) {
            setArriving(false);
            setGuide(false);
            setNotifying(false);
            setSettingsShown(false);
            setSavedShown(false);
            setAdminPage(false);
            list(route && 'author' in route ? route.author : null, route && 'author' in route ? route.list ?? 'posts' : route ? route.timeline : 'posts');
            return;
        }
        // The list of boosts is opened by its address, and closed by the post's.
        // Its version is not part of the address, so the list it opens is of every version.
        const listed = route.boosts ? { of: route.publication } : null;
        const relating = route.related ? { of: route.publication } : null;

        if (shown.current.open?.did === route.publication) {
            setArriving(false);
            setGuide(false);
            setBoostsOf(current => (listed && current?.of === listed.of ? current : listed));
            setRelatedOf(current => (relating && current?.of === relating.of ? current : relating));
            if (asked) {
                setAtVersion(version(route.publication));
            }
            setWalkingOf(route.within ? { of: route.publication, within: route.within } : null);
            // The same thread, at another reply or at none.
            if (shown.current.marked?.reply !== route.reply) {
                setFocus(route.reply ? { root: route.publication, reply: route.reply } : null);
            }
            return;
        }
        setArriving(true);

        let found: Publication | undefined;
        let said = 'Nothing is published at that link, or not yet.';

        try {
            found = await api.publication(route.publication);
        }
        catch (failure) {
            said = message(failure);
        }
        if (mine !== arrivals.current) {
            return;
        }
        setArriving(false);
        setGuide(false);
        // What its author withdrew is published no longer.
        if (found?.state === 'published' && found.memeplex) {
            setOpened(found);
            setWalkingOf(route.within ? { of: found.did ?? route.publication, within: route.within } : null);
            setFocus(route.reply ? { root: route.publication, reply: route.reply } : null);
            // A list is of the publication found, which the indexer names by
            // its first DID whichever DID of its chain the address named.
            setBoostsOf(listed && { of: found.did ?? listed.of });
            setRelatedOf(relating && { of: found.did ?? relating.of });
            setAtVersion(version(found.did ?? route.publication));
            return;
        }
        // The address stays the one followed, over the reader's timeline, so
        // that what it says is of that address.
        addressed.current = pathOf(null);
        list(null, 'posts');
        setLost(said);
    }, [api, setOpen]);

    // Opens a reply in the thread of the publication its conversation starts
    // from, found by following each reply's target up to one that is not a
    // reply. An ancestor that cannot be read ends the walk, and the thread
    // starts at the nearest one that could. Where not even the reply's own
    // target can be read, the reply is opened alone.
    const openInThread = useCallback(async (reply: Publication) => {
        // A walk counts as going somewhere, so that of two clicks the later one wins.
        const from = arrivals.current += 1;
        const targetOf = (each: Publication) => (typeof each.memeplex?.target === 'string' ? each.memeplex.target : undefined);
        let root: Publication | undefined;

        for (let next = targetOf(reply), step = 0; next && step < THREAD_DEPTH; step += 1) {
            const found = await asItIs(reading, next);

            if (!found) {
                break;
            }
            root = found;
            if (found.memeplex?.kind !== 'reply') {
                break;
            }
            next = targetOf(found);
        }
        if (arrivals.current !== from) {
            return;
        }
        if (!root?.did || !reply.did) {
            setOpen(reply);
            return;
        }
        setOpened(root);
        setWalkingOf(null);
        setFocus({ root: root.did, reply: reply.did });
        setBoostsOf(null);
        setRelatedOf(null);
        setAtVersion(null);
    }, [reading, setOpen]);
    const opening = useCallback((publication: Publication, inThread?: boolean) => {
        if (inThread && publication.memeplex?.kind === 'reply') {
            openInThread(publication);
        }
        else {
            setOpen(publication);
        }
    }, [openInThread, setOpen]);

    const arrived = useRef(false);

    useEffect(() => {
        if (!arrived.current) {
            arrived.current = true;
            arrive();
        }
        window.addEventListener('popstate', arrive);

        return () => {
            window.removeEventListener('popstate', arrive);
        };
    }, [arrive]);

    // Follows and unfollows change the current feed.
    const follow = (did: string) => {
        if (!feeds.current || !FEED_DID.test(did) || did === me.did) {
            return;
        }
        feeds.change(feeds.current, now => (now.follows.includes(did) ? now : { ...now, follows: [...now.follows, did] }));
    };

    // Goes to one author's posts, or back to the reader's timeline. What was
    // shown is another's list, so it is put away until the new one is read.
    const visit = (did: string | null) => {
        setFinding(null);
        setGuide(false);
        setNotifying(false);
        setSettingsShown(false);
        setSavedShown(false);
        setAdminPage(false);
        setFeedPage(null);
        setPublishedPage(null);
        setReadingFeed(null);
        // The list shown is already this one's: an open post is closed on it,
        // and it is read anew as it is when a post is closed any other way.
        if (did === author) {
            if (open || notifying || settingsShown || savedShown || adminPage || feedPage || publishedPage) {
                setOpen(null);
                loadTimeline();
            }
            return;
        }
        setOpen(null);
        setWriting(false);
        setTimeline(null);
        setFetched(0);
        setTotal(0);
        setListing('posts');
        setAuthor(did);
    };

    // Goes to the reader's timeline with its composer opened on a post that
    // retracts the version of `publication` shown.
    const retract = useCallback(async (publication: Publication) => {
        const version = shownVersion(publication);

        if (!publication.did || !version) {
            return;
        }

        window.history.pushState(null, '', pathOf(null));
        await arrive();
        setWriting(false);
        setDrafting(now => ({
            relations: [{ relation: 'retracts', target: publication.did!, targetVersion: version }],
            retraction: true,
            n: (now?.n ?? 0) + 1,
            origin: { relation: 'retracts', target: publication.did! },
        }));
    }, [arrive]);

    // Shows an author's posts, or the author's replies. What was shown is the
    // other list, so it is put away until this one is read.
    // It compares with the list shown now, which may have changed while a
    // publication that asks for its list was being submitted.
    const list = (which: Listing) => {
        if (which === shown.current.listing) {
            return;
        }
        setTimeline(null);
        setFetched(0);
        setTotal(0);
        setListing(which);
    };

    const unfollow = (did: string) => {
        if (feeds.current) {
            feeds.change(feeds.current, now => ({ ...now, follows: without(now.follows, did) }));
        }
    };

    // Makes a feed current, and shows the timeline through it.
    const readThrough = (did: string) => {
        feeds.choose(did);
        visit(null);
    };

    // The grants the service can change an object under. An object published
    // under another, by another client or under a grant since revoked, is the
    // reader's and is not this service's to withdraw.
    const grants = new Set([...(me.grant ? [me.grant] : []), ...me.others ?? []]);
    const grantsKey = [...grants].join(' ');
    // Reply in a list's row opens the publication with its reply box ready.
    // Made anew only when what it holds changes, since the rows read again when it does.
    const rows = useMemo(() => ({
        api,
        me,
        grants: new Set(grantsKey ? grantsKey.split(' ') : []),
        reply: (publication: Publication) => {
            setOpen(publication);
            setReplyTo(now => ({ of: publication.did!, n: (now?.n ?? 0) + 1 }));
        },
    }), [api, me, grantsKey, setOpen]);

    // One the reader has withdrawn is theirs to change no more, though the
    // indexer shows it until that is anchored.
    const ownNow = (each: Publication) =>
        each.memeplex?.author === me.did && each.state === 'published' && !taken.has(each.did ?? '') && !settled.has(each.did ?? '')
        && !moving.where.has(each.did ?? '');
    const heldHere = (each: Publication) => ownNow(each) && grants.has(String(each.memeplex?.grant));
    // A publication of the reader's that another site, or their own key,
    // holds is changed by continuing it here, which is a creation: the
    // reader's grant has to allow its kind. A published feed is changed from
    // its feed's page.
    const changeable = (each: Publication) => heldHere(each)
        || (ownNow(each) && actionOf(each.memeplex?.kind) !== undefined && may(me, actionOf(each.memeplex?.kind)));

    // The boosts of the reader's that the service is being asked to withdraw,
    // which are out of the list from when the reader asks.
    const [undoing, setUndoing] = useState<ReadonlySet<string>>(new Set());

    // Takes back a boost of the reader's from its card in the list, anchored or
    // waiting. It is kept as taken back, as one taken back under its post is,
    // so that it stays out of the list until the indexer shows it withdrawn.
    const unboost = async (did: string, target: string) => {
        setUndoing(had => new Set([...had, did]));
        try {
            await api.withdraw(did);
            change(now => [...now.filter(each => each.did !== did), { target, did, withdrawn: true, what: 'Your boost' }]);
            // The list the reader is at when it is done, which may not be the one it was undone in.
            await shown.current.loadTimeline();
        }
        catch (failure) {
            setError(message(failure));
        }
        finally {
            setUndoing(had => new Set([...had].filter(each => each !== did)));
        }
    };

    // What the reader has published that waits to be anchored, where the list
    // shown is one it belongs in: the reader's posts in the reader's timeline
    // and among the reader's posts, and the reader's replies among those.
    //
    // Where the reader's own things are listed apart, each waits in its own
    // list: a paper among the papers, an article, which has a title, among the
    // articles, and a post among the posts.
    //
    // `waiting` is held in the order it was published; the newest is shown at
    // the top, as the anchored timeline below shows its newest first.
    const belongs = (each: Waiting): Listing => (each.target ? 'replies' : each.paper ? 'papers' : each.collection ? 'collections' : each.title !== undefined ? 'articles' : 'posts');
    const pending = author && author !== me.did ? [] : waiting.filter(each => belongs(each) === listing).reverse();
    const currentHides = feeds.doc?.hides;
    const blocking = useMemo<Blocking>(() => ({
        me: me.did,
        ...(currentHides ? { hides: new Set(currentHides) } : {}),
        ...(visitor ? {} : { block }),
    }), [me.did, currentHides, visitor, block]);
    // The feeds that block the author whose page is shown. Their publications
    // are not listed, from the moment the user blocks them.
    const blockers = author && author !== me.did ? blockedIn(author) : [];
    const publishedBlockers = author && author !== me.did ? blockedInPublished(author) : [];
    // What the list shows of what the indexer gave: none of what the reader has
    // withdrawn, which the indexer shows until that is anchored.
    // Only the user's own feeds, whose hides the page changes itself, empty the
    // list: what is read of a published feed here is shown, and the service
    // applies its lists as they are now.
    const listed = blockers.length > 0
        ? []
        : timeline?.filter(each => !withdrawals.dids.has(each.did ?? '') && !undoing.has(each.did ?? ''));
    // The count in the Timeline heading covers only the new posts that are
    // listed.
    const listedFresh = listed?.filter(each => fresh.dids.has(each.did ?? '')).length ?? 0;
    const freshCount = listedFresh === fresh.dids.size ? fresh.count : listedFresh ? String(listedFresh) : '';
    // The reader's boosts that wait to be anchored, which are kept with their
    // other responses, and are among the reader's posts until the indexer lists them.
    const boosting = pendings.filter(each => each.boost && !each.withdrawn);
    // Newest first, as the timeline is.
    const boosts = (!author || author === me.did) && listing === 'posts'
        ? boosting.filter(each => !undoing.has(each.did) && !timeline?.some(shown => shown.did === each.did)).reverse()
        : [];

    // What each of the reader's own posts in the list says in an edit that waits.
    const edits = useOwnEdits(api, me.did, timeline, refreshes);

    // How an embed in a text is shown: an object at its version from the
    // indexer, as a card, and an image from the service.
    //
    // What an embed shows is read apart from the list or thread it is in, and
    // is asked for again when that is; what was found of a version is kept
    // for the page (`Api.revision`), so only a read that failed is made again.
    //
    // A thread that has been read shows its replies, the withdrawn among them:
    // one of the reader's that it shows waits no more.
    const read = useCallback((shown: string[]) => {
        setRefreshes(count => count + 1);
        setWaiting(current => (current.some(each => shown.includes(each.did)) ? current.filter(each => !shown.includes(each.did)) : current));
    }, []);
    // What is kept is every page's of this reader in this browser, and another
    // page may have added to it. So this page writes what it changed, the
    // entries it holds and the removal of those it has put away, onto what is
    // there, and leaves the rest.
    const kept = useRef(waiting);

    useEffect(() => {
        const mine = new Map(waiting.map(each => [each.did, each]));
        const gone = new Set(kept.current.filter(each => !mine.has(each.did)).map(each => each.did));

        kept.current = waiting;
        try {
            const others = readWaiting(me.did).filter(each => !mine.has(each.did) && !gone.has(each.did));

            localStorage.setItem(WAITING + me.did, JSON.stringify([...others, ...waiting]));
        }
        catch {
            // A browser that keeps nothing still shows what waits, until the page is left.
        }
    }, [me.did, waiting]);

    // What another page of this reader writes is what is so: it added what it
    // published and removed what it put away. This page takes it up, so that it
    // shows the same and does not write back what the other removed. The same
    // holds of the reader's responses that wait, and of those taken back.
    useEffect(() => {
        const taken = (event: StorageEvent) => {
            if (event.key === WAITING + me.did) {
                const stored = readWaiting(me.did);

                kept.current = stored;
                setWaiting(stored);
            }
            // What another page put away of a withdrawal stays withdrawn here
            // while the page is open, and nothing is asked about it: one put
            // away because it was not attributed stays out of sight here until
            // the page is read anew, and the page that found that tells the reader.
            if (event.key === PENDING + me.did) {
                const stored = readPending(me.did);
                const still = new Set(stored.filter(each => each.withdrawn).map(each => each.did));

                settle(holding.current.tookBack.filter(did => !still.has(did)));
                setPendings(stored);
            }
            if (event.key === WITHDRAWN + me.did) {
                const stored = new Set(readWithdrawn(me.did));

                settle([...holding.current.taken].filter(did => !stored.has(did)));
                setTaken(stored);
            }
            if (event.key === MOVED + me.did) {
                const stored = readMoved(me.did);
                const ended = movedNow.current.filter(each => !stored.some(one => one.did === each.did));

                // A move another page saw arrive is read here too, so that the
                // open publication shows its new holder before it is changeable.
                arrivedOf(ended).then(found => {
                    showArrived(found);
                    setMoved(readMoved(me.did));
                });
            }
        };

        window.addEventListener('storage', taken);

        return () => window.removeEventListener('storage', taken);
    }, [me.did, settle, arrivedOf, showArrived]);

    // Asks the service where each thing that waits stands, when the list or a
    // thread is read and when there is something new to ask about. The indexer
    // shows only what is published, so it cannot say that something never will be.
    const held = waiting.map(each => each.did).join(' ');

    useEffect(() => {
        let current = true;
        const dids = held ? held.split(' ') : [];

        Promise.all(dids.map(async did => [did, await api.state(did).catch(() => undefined)] as const)).then(answers => {
            const said = new Map(answers);

            if (!current) {
                return;
            }
            setWaiting(now => {
                const next = now.flatMap(each => {
                    const answer = said.get(each.did);

                    if (!answer) {
                        return [each];
                    }
                    // What is published is the indexer's to show.
                    if (answer.state === 'published' || answer.state === 'withdrawn') {
                        return [];
                    }

                    const failed = answer.state === 'none' || answer.state === 'unsupported';
                    const registry = answer.registry ?? each.registry;

                    // Whatever else the entry holds is kept: what it says, and a review's verdict.
                    const { failed: _failed, ...held } = each;

                    void _failed;

                    return Boolean(each.failed) === failed && each.registry === registry
                        ? [each]
                        : [{ ...held, registry, ...(failed ? { failed } : {}) }];
                });

                return next.length === now.length && next.every((each, index) => each === now[index]) ? now : next;
            });
        });

        return () => { current = false; };
    }, [api, held, refreshes]);

    // A move waits no more once the indexer shows the object held where it was
    // moved to. The indexer is asked when the page starts, when the list or a
    // thread is read, on the activity poll and when a move ends, a few objects
    // at a time; not after each part of a move that is under way.
    useEffect(() => {
        const asked = movedNow.current;

        if (asked.length === 0) {
            return undefined;
        }

        let current = true;

        arrivedOf(asked).then(found => {
            if (current && found.length > 0) {
                showArrived(found);
                keepMoved(all => all.filter(each => !found.some(one => one.did === each.did)));
            }
        });

        return () => { current = false; };
    }, [arrivedOf, showArrived, refreshes, settleAsks, keepMoved]);

    // A boost of the reader's that the list shows is anchored, and waits no more.
    useEffect(() => {
        const shown = new Set(timeline?.map(each => each.did));
        const settled = (each: Pending) => Boolean(each.boost && !each.withdrawn && shown.has(each.did));

        if (pendings.some(settled)) {
            change(now => now.filter(each => !settled(each)));
        }
    }, [timeline, pendings, change]);

    // What the reader was told of their boosts that will never be published,
    // and of their withdrawals that were not attributed.
    const [told, setTold] = useState<string[]>([]);
    // The service is asked where each boost that waits stands, as it is of what
    // else waits. Where a post is open, what waits of the reader's responses to
    // it is asked about there, and the reader told there.
    const boostsHeld = open ? '' : boosting.map(each => each.did).join(' ');

    useEffect(() => {
        if (!boostsHeld) {
            return undefined;
        }

        let current = true;
        const dids = boostsHeld.split(' ');

        Promise.all(dids.map(did => api.state(did).catch(() => undefined))).then(answers => {
            const never = dids.filter((_, at) => answers[at]?.state === 'none' || answers[at]?.state === 'unsupported');

            if (!current || never.length === 0) {
                return;
            }
            change(now => now.filter(each => !(each.boost && !each.withdrawn && never.includes(each.did))));
            setTold(said => [...said, ...never.map(() => 'Your boost was not published: it was not anchored under a grant in force.')]);
        });

        return () => { current = false; };
    }, [api, boostsHeld, refreshes, change]);

    // Where each of the reader's withdrawals stands, asked when the list is
    // read: of what they withdrew, and of the responses they took back, as an
    // open post asks of the responses to it. One the indexer shows withdrawn,
    // or of an object the service says never will be published, is put away.
    // One that was anchored and not attributed is put away as well, and what
    // it would have withdrawn is shown again: the reader is told.
    const withdrawnHeld = open ? '' : [...taken].join(' ');
    const tookBackHeld = open ? '[]' : JSON.stringify(pendings.filter(each => each.withdrawn).map(each => [each.did, each.what ?? '', each.via ?? '']));

    useEffect(() => {
        const posts = withdrawnHeld ? withdrawnHeld.split(' ') : [];
        const responses = JSON.parse(tookBackHeld) as [string, string, string][];

        if (posts.length === 0 && responses.length === 0) {
            return undefined;
        }

        let current = true;
        // A withdrawal is a version of an object made before. The service
        // gives no identity of it, so it is the object's last version that the
        // indexer says was attributed or not.
        //
        // A withdrawal made by continuing a publication held elsewhere is asked
        // about at the continuation, which withdraws nothing when it never
        // counts: another site continued the publication first. A post's
        // continuation is kept by its first DID, and a response's with it (`via`).
        const stands = async (did: string, kept?: string): Promise<{ ended?: 'refused' | 'lost' | 'done'; read?: Publication }> => {
            const via = kept || readContinued(me.did)[did];
            const said = await api.state(via ?? did).catch(() => undefined);
            const read = await api.publication(did).catch(() => undefined);
            const last = read?.versions[read.versions.length - 1];
            const never = said?.state === 'none' || said?.state === 'unsupported';

            if (last?.outcome === 'unattributed' && last.type === 'delete') {
                return { ended: 'refused', read };
            }
            if (via && never && read?.state !== 'withdrawn') {
                return { ended: 'lost', read };
            }

            return { ended: never || read?.state === 'withdrawn' ? 'done' : undefined, read };
        };
        const what = (read?: Publication) => (read?.memeplex?.kind === 'reply'
            ? 'Your reply'
            : read?.memeplex?.kind === 'paper' ? 'Your paper' : typeof read?.memeplex?.title === 'string' ? 'Your article' : 'Your post');

        Promise.all([Promise.all(posts.map(did => stands(did))), Promise.all(responses.map(([did, , via]) => stands(did, via)))]).then(([postsStand, responsesStand]) => {
            const endedPosts = posts.filter((_, at) => postsStand[at].ended);
            const endedResponses = responses.filter((_, at) => responsesStand[at].ended).map(([did]) => did);

            if (!current || (endedPosts.length === 0 && endedResponses.length === 0)) {
                return;
            }
            // What the indexer shows withdrawn stays so in this page; what was not attributed is shown again.
            settle([
                ...posts.filter((_, at) => postsStand[at].ended === 'done'),
                ...responses.filter((_, at) => responsesStand[at].ended === 'done').map(([did]) => did),
            ]);
            const refused = [
                ...posts.filter((_, at) => postsStand[at].ended === 'refused' || postsStand[at].ended === 'lost'),
                ...responses.filter((_, at) => responsesStand[at].ended === 'refused' || responsesStand[at].ended === 'lost').map(([did]) => did),
            ];

            endedPosts.forEach(did => keepContinued(me.did, did));

            setSettled(had => (refused.some(did => had.has(did)) ? new Set([...had].filter(did => !refused.includes(did))) : had));
            if (endedPosts.length > 0) {
                keepTaken(all => all.filter(did => !endedPosts.includes(did)));
            }
            if (endedResponses.length > 0) {
                change(now => now.filter(each => !(each.withdrawn && endedResponses.includes(each.did))));
            }
            setTold(said => [
                ...said,
                ...posts.flatMap((_, at) => (postsStand[at].ended === 'refused'
                    ? [`${what(postsStand[at].read)} was not withdrawn: its withdrawal was not anchored under a grant in force.`]
                    : postsStand[at].ended === 'lost' ? [`${what(postsStand[at].read)} was not withdrawn: another site continued it first.`] : [])),
                ...responses.flatMap(([, made], at) => (responsesStand[at].ended === 'refused'
                    ? [`${made || 'What you took back'} was not taken back: its withdrawal was not anchored under a grant in force.`]
                    : responsesStand[at].ended === 'lost' ? [`${made || 'What you took back'} was not taken back: another site continued it first.`] : [])),
            ]);
        });

        return () => { current = false; };
    }, [api, me.did, withdrawnHeld, tookBackHeld, refreshes, change, keepTaken, settle]);

    // How many continuations of the reader's have been put away, which an open
    // thread reads its pending edit again for.
    const [putAway, setPutAway] = useState(0);

    // Each continuation the service made to edit a publication of the reader's
    // waits until the indexer shows it as the publication's head. One the
    // service says will never count is put away, and the reader told: another
    // site continued the publication first, and the publication is shown as
    // that site left it. Withdrawals are asked about above.
    useEffect(() => {
        const asked = Object.entries(readContinued(me.did)).filter(([did]) => !taken.has(did));

        if (asked.length === 0) {
            return undefined;
        }

        let current = true;

        Promise.all(asked.map(async ([did, continuation]) => {
            const said = await api.state(continuation).catch(() => undefined);

            if (said?.state === 'none' || said?.state === 'unsupported') {
                return 'lost' as const;
            }

            // The state is asked at the head, which may have moved on past the
            // continuation, so whether it is part of the publication is read
            // whatever the state says.
            const read = await api.publication(did).catch(() => undefined);

            return read && (read.head === continuation || read.chain?.includes(continuation)) ? 'done' as const : undefined;
        })).then(answers => {
            if (!current) {
                return;
            }
            asked.forEach(([did], at) => {
                if (answers[at]) {
                    keepContinued(me.did, did);
                }
            });
            if (answers.includes('lost')) {
                setTold(said => [...said, ...answers.filter(each => each === 'lost').map(() => 'Your edit was not published: another site continued this publication first.')]);
                setRefreshes(count => count + 1);
                setPutAway(count => count + 1);
            }
        });

        return () => { current = false; };
    }, [api, me.did, taken, refreshes]);

    const uploads = useMemo<Uploading | undefined>(() => (me.grant ? { image: api.upload, file: api.attach } : undefined), [api, me.grant]);
    const embedding = useMemo<Embedding>(() => ({
        object: api.revision,
        image: api.image,
        owner: api.owner,
        file: api.fileAsset,
        download: file => api.download(file, file.filename),
        play: api.play,
        view: api.view,
        card: object => <Quoted publication={object as Publication} />,
        read: refreshes,
        resumed: api.resumed,
    }), [api, refreshes]);

    // Signed out only when the service says so: the session is a cookie the
    // page cannot remove, and a reader who is told they are signed out must be.
    // What is seen, and the changes to the feeds and preferences, are sent
    // while the session still exists. A browser may be shared, so where the
    // user has drafts in it, they choose first whether to save them to a
    // file, keep them on this device or discard them, and may stay signed in.
    // Gives whether to go on.
    const [askingDrafts, setAskingDrafts] = useState<((signOut: boolean) => void) | undefined>(undefined);
    const leaving = async () => {
        await Promise.all([flushSeen(), feeds.flush(), flushPreferences(), drafts.flush()]);

        return drafts.all().length === 0 || new Promise<boolean>(done => setAskingDrafts(() => (signOut: boolean) => {
            setAskingDrafts(undefined);
            done(signOut);
        }));
    };
    // Once the session has ended, the pages are shown as to a visitor, in the
    // system's theme.
    const signedOut = () => {
        applyTheme('system');
        onSignedOut();
    };
    const signOut = async () => {
        if (!await leaving()) {
            return;
        }
        try {
            await api.logout();
        }
        catch (failure) {
            setError(`You are still signed in: ${message(failure)}`);
            return;
        }
        signedOut();
    };

    // Removes what the site keeps about the user, once every change sent so
    // far has been saved, so that none of them makes a new settings vault
    // afterwards. The service signs the user out; this browser then forgets
    // what it kept for them.
    const removeAll = async (): Promise<PublishedOwn[] | string | undefined> => {
        if (!await leaving()) {
            return 'you cancelled';
        }
        try {
            await base.removeSettings();
        }
        catch (failure) {
            return failure instanceof StillPublished ? failure.published : message(failure);
        }
        forgetIn(me.did);
        onSignedOut();

        return undefined;
    };

    // What this browser keeps for the user that waits to be anchored, each
    // with the way to stop showing it.
    const keptHere: KeptItem[] = [
        ...waiting.map((each, at) => ({ key: `waiting ${each.did} ${at}`, what: waitingWhat(each), stop: () => dismiss(each.did) })),
        ...pendings.map((each, at) => ({
            key: `pending ${each.did} ${at}`,
            what: pendingWhat(each),
            stop: () => change(now => now.filter(one => !(one.did === each.did && one.target === each.target && one.withdrawn === each.withdrawn))),
        })),
        ...[...taken].map(did => ({ key: `withdrawn ${did}`, what: `Withdrawal of ${short(did)}`, stop: () => keepTaken(all => all.filter(each => each !== did)) })),
        ...moved.map(each => ({ key: `moved ${each.did}`, what: `Move of ${short(each.did)} to ${each.where}`, stop: () => keepMoved(all => all.filter(one => one.did !== each.did)) })),
    ];
    const stopAll = () => {
        setWaiting([]);
        change(() => []);
        keepTaken(() => []);
        keepMoved(() => []);
    };

    // A visitor whose address names nothing has nothing to read, and signs in.
    // The sign-in is at one place in the page wherever the visitor goes, so
    // that one under way is not put away by going somewhere else.
    const nowhere = visitor && !open && (!author || notifying || settingsShown || savedShown) && !guide && !publishedPage && !finding;

    return (
        <Ways drafts={drafts} visit={visit} open={opening} showVersion={showVersion} naming={naming} gone={gone} withdrawals={withdrawals} responding={responding} moving={moving} embedding={embedding} upload={uploads} blocking={blocking} siteBlocking={siteBlocklists.blocking} saving={saving} reading={reading} rows={rows} pinning={pinning}>
            {askingDrafts && <SigningOutDrafts drafts={drafts} onDone={askingDrafts} />}
            {/* A link to something the pages show is followed within them, and
                not by asking the service for the page anew. */}
            <main
                onClick={event => {
                    const link = (event.target as Element).closest?.('a.when, a.own');
                    const path = link?.getAttribute('href');

                    if (path && plainClick(event)) {
                        event.preventDefault();
                        window.history.pushState(null, '', path);
                        arrive();
                    }
                }}
            >
                <header className="top">
                    <Title />
                    {!visitor && (
                        <a className="own" href={pathOf({ notifications: true })} onClick={event => { if (plainClick(event)) { setNotified(count => count + 1); } }}>
                            Notifications{unread && ` (${unread})`}
                        </a>
                    )}
                    {!visitor && <a className="own" href={pathOf({ saved: true })}>Saved</a>}
                    {!visitor && feeds.list.length > 0 && (
                        <span className="switcher">
                            <label>
                                Feed{' '}
                                <select value={feeds.current ?? ''} onChange={event => readThrough(event.target.value)}>
                                    {feeds.list.map(each => <option key={each.did} value={each.did}>{titleOf(each)}</option>)}
                                </select>
                            </label>
                            {feeds.current && <a className="own" href={pathOf({ feed: feeds.current })}>Edit feed</a>}
                        </span>
                    )}
                    <SearchBox
                        key={finding && 'search' in finding ? finding.search : ''}
                        initial={finding && 'search' in finding ? finding.search : ''}
                        onSearch={query => { window.history.pushState(null, '', pathOf({ search: query })); arrive(); }}
                    />
                    {me.admin && <a className="own" href={pathOf({ admin: true })}>Admin</a>}
                    {!visitor && <Identity did={me.did} />}
                    {!visitor && <a className="own" href={pathOf({ settings: true })}>Settings</a>}
                    {visitor && !nowhere && !signing && <button className="quiet" onClick={() => setSigning(true)}>Sign in</button>}
                </header>

                {nowhere && !arriving && (
                    <Introduction>
                        {(timeline?.length !== 0 || fetched < total || TABS.some(tab => tab !== listing && filled[tab])) && (featured.length > 0 || siteReads) && (
                            <section id="landing-list">
                                <h2>Published here</h2>
                                <Tabs label="What is listed" tabs={timelineTabs()} selected={listing as Tab} onSelect={list} panel="landing-list" />
                                {timeline === null && <p className="muted">Loading…</p>}
                                {timeline?.length === 0 && <p className="muted">Nothing here yet.</p>}
                                <Reads.Provider value={refreshes}>{timeline?.map(each => (
                                    <Post key={each.did} publication={each} answers onOpen={opened => setOpen(opened.did === each.did ? each : opened)} />
                                ))}</Reads.Provider>
                                {timeline && fetched < total && (
                                    <button className="quiet" onClick={() => loadTimeline({ shown: timeline, from: fetched })}>Older</button>
                                )}
                            </section>
                        )}
                    </Introduction>
                )}
                {visitor && onSignedIn && (signing || (nowhere && !arriving)) && <SignIn api={api} onSignedIn={onSignedIn} onStarted={started} pollMs={pollMs ?? 3000} />}
                {nowhere && arriving && <p className="muted">Loading…</p>}
                {!visitor && !guide && !me.grant && <GrantPrompt me={me} onChecked={onCheck} />}
                {error && <p role="alert" className="error">{error}</p>}
                {lost && <p role="alert" className="error">{lost}</p>}
                {feeds.error && <p role="alert" className="error">{feeds.error}</p>}
                {preferenceError && <p role="alert" className="error">{preferenceError}</p>}
                {unstored && <p role="alert" className="error">Your feeds could not be read, so your timeline shows only your own posts: {unstored}</p>}

                {guide ? <WalletGuide /> : nowhere ? null : open ? (
                    <>
                        {/* What the reader is told of their own changes, such as an edit another site
                            continued first, is shown with an open post as with the timeline. */}
                        {told.map((each, index) => <p key={index} role="alert" className="error">{each}</p>)}
                        {/* Keyed by the publication, so that one post's boosts are never shown under another. */}
                        {listingBoosts && (
                            <BoostList key={open.did} api={api} me={me} target={open} shown={listingBoosts.shown} version={listingBoosts.version} onBack={() => setBoostsOf(null)} />
                        )}
                        {listingRelated && !listingBoosts && (
                            <RelatedList key={open.did} api={api} me={me} target={open} shown={listingRelated.shown} onBack={() => setRelatedOf(null)} />
                        )}
                        {/* The thread is hidden, not unmounted, while a list of boosts or of
                            related publications is shown, so that what the user was writing in it is kept. */}
                        <div hidden={listingInstead}>
                            <Walking.Provider value={walking}>
                                <Thread
                                    key={open.did}
                                    api={api}
                                    me={me}
                                    grants={grants}
                                    root={open}
                                    mine={changeable(open)}
                                    waiting={waiting}
                                    onPublished={published => setWaiting(current => [...current, published])}
                                    onDismiss={dismiss}
                                    onBack={() => { setOpen(null); loadTimeline(); }}
                                    onWithdrawn={() => {
                                        // The reader may have gone elsewhere while it was withdrawn: only the post withdrawn is put away.
                                        withdrawals.add(open.did!);
                                        if (shown.current.open?.did === open.did) {
                                            setOpen(null);
                                        }
                                        shown.current.loadTimeline();
                                    }}
                                    onRead={read}
                                    marked={marked?.reply}
                                    onlyAtFirst={preferences.onlyThisVersion === true}
                                    onBoosts={(version, showing) => setBoostsOf({ of: open.did!, shown: showing, ...(version ? { version } : {}) })}
                                    onRelated={showing => setRelatedOf({ of: open.did!, shown: showing })}
                                    onRetract={visitor ? undefined : retract}
                                    showing={atVersion && atVersion.of === open.did ? atVersion : undefined}
                                    reread={putAway}
                                    replying={replyTo && replyTo.of === open.did ? replyTo.n : undefined}
                                />
                            </Walking.Provider>
                        </div>
                    </>
                ) : finding ? (
                    <FindPage api={api} me={me} route={finding} onOpen={setOpen} />
                ) : feedPage ? (
                    <FeedPage
                        key={feedPage}
                        api={base}
                        me={me}
                        did={feedPage}
                        feeds={feeds}
                        site={site}
                        onChoose={readThrough}
                        onMade={did => { feeds.choose(did); setFeedPage(did); }}
                        onDeleted={() => visit(null)}
                    />
                ) : publishedPage ? (
                    <PublishedFeedPage
                        key={publishedPage}
                        base={base}
                        api={api}
                        me={me}
                        did={publishedPage}
                        list={publishedList}
                        onList={setPublishedList}
                        feeds={feeds}
                        listed={!unstored}
                        onMade={did => { feeds.choose(did); setPublishedPage(null); setReadingFeed(null); setFeedPage(did); }}
                        onOpen={setOpen}
                        onRead={found => setFeedRead({ visit: feedVisit, did: publishedPage, found })}
                    />
                ) : savedShown && saving ? (
                    <SavedPage api={api} me={me} saving={saving} onOpen={opening} />
                ) : settingsShown ? (
                    <Settings
                        api={base}
                        me={me}
                        now={grantNow}
                        feeds={feeds}
                        site={site}
                        unstored={unstored}
                        preferences={preferences}
                        onPreference={prefer}
                        kept={keptHere}
                        onStopAll={stopAll}
                        onSignOut={signOut}
                        onRemove={removeAll}
                        onMade={did => { feeds.choose(did); setSettingsShown(false); setFeedPage(did); }}
                        onMoved={moving.add}
                        onCheck={onCheck}
                    />
                ) : notifying ? (
                    <Notifications key={notified} api={api} me={me} seen={seen} onShown={shownNotifications} />
                ) : adminPage ? (
                    <AdminPage api={base} me={me} blocklists={siteBlocklists} onLeaving={leaving} onSignedOut={signedOut} />
                ) : (
                    <>
                        {author && (
                            <section className="card author">
                                <Identity did={author} />
                                <p>
                                    {doc && author !== me.did && (follows.includes(author)
                                        ? <button className="quiet" onClick={() => unfollow(author)}>Unfollow</button>
                                        : <button className="quiet" onClick={() => follow(author)}>Follow</button>)}
                                    <Zap author={author} />
                                    {!visitor && author !== me.did && blocking.hides && !blocking.hides.has(author) && (
                                        <button className="quiet" onClick={() => block(author, true)}>Block</button>
                                    )}
                                    {siteBlocklists.blocking && author !== me.did && (
                                        <button
                                            className="quiet"
                                            onClick={async () => {
                                                const failure = await siteBlocklists.blocking!.block(author, !siteBlocklists.blocking!.members.has(author));

                                                if (failure) {
                                                    setError(failure);
                                                }
                                            }}
                                        >
                                            {siteBlocklists.blocking.members.has(author) ? 'Unblock on this site' : 'Block on this site'}
                                        </button>
                                    )}
                                    {doc && author !== me.did && (
                                        <button className="quiet" onClick={() => trustLabeller(author, !labellers.includes(author))}>
                                            {labellers.includes(author) ? 'Stop using their labels' : 'Use their labels'}
                                        </button>
                                    )}
                                    <Copy text={linkTo({ author, list: listing })} label="Copy link" unable={`Could not copy. The link is ${linkTo({ author, list: listing })}`} />
                                    <Copy text={author} label="Copy DID" unable={`Could not copy. The DID is ${author}`} />
                                </p>
                            </section>
                        )}
                        {author && (
                            <Reads.Provider value={refreshes}>
                                <PinnedList key={author} api={api} author={author} own={author === me.did && !visitor ? pinning.own : undefined} onOpen={opening} />
                            </Reads.Provider>
                        )}
                        {author && (
                            <Tabs
                                label="What of this author's is listed"
                                tabs={[['posts', 'Posts'], ['articles', 'Articles'], ['papers', 'Papers'], ['replies', 'Replies'], ['feeds', 'Feeds'], ['collections', 'Collections']]}
                                selected={listing}
                                onSelect={list}
                                panel="author-list"
                            />
                        )}
                        {(blockers.length > 0 || publishedBlockers.length > 0) && (
                            <section className="card" aria-labelledby="blocked-by">
                                <h2 id="blocked-by">Blocked</h2>
                                <p className="muted">Nothing of theirs is shown while they are blocked in your feed or a feed it includes.</p>
                                {publishedBlockers.map(each => (
                                    <p key={each.did}>
                                        Blocked in the published feed <FeedLink feed={each} />, which your feed includes. Remove it from your feed to unblock them.
                                    </p>
                                ))}
                                {blockers.map(each => (
                                    <p key={each.did}>
                                        Blocked in <FeedLink feed={ownSource(each)} />{' '}
                                        <button className="quiet" aria-label={`Unblock in ${titleOf(each)}`} onClick={() => changeFeed(each.did, now => ({ ...now, hides: without(now.hides, author!) }))}>
                                            Unblock
                                        </button>
                                    </p>
                                ))}
                            </section>
                        )}
                        {!author && may(me, 'memeplex:post') && !writing && (
                            <>
                                <Composer
                                    key={drafting?.n ?? 0}
                                    draftKey={timelineDraft('post', drafting?.origin)}
                                    label={drafting?.retraction ? 'Reason for the retraction' : 'Post'}
                                    relating={{ api, initial: drafting?.relations ?? [] }}
                                    onCancel={drafting ? () => setDrafting(null) : undefined}
                                    onPublish={async (text, _verdict, relations = []) => {
                                        const did = await api.publish({ kind: 'post', text, ...relationsField(relations) });

                                        setWaiting(current => [...current, { did, text }]);
                                        setDrafting(null);
                                        // What waits is shown on the tab it belongs to.
                                        list('posts');
                                    }}
                                />
                                <p>
                                    <button className="quiet" onClick={() => setWriting('article')}>{drafts.draftOf(timelineDraft('article', drafting?.origin)) ? 'Continue your article' : 'Write an article'}</button>{' '}
                                    <button className="quiet" onClick={() => setWriting('paper')}>{drafts.draftOf(timelineDraft('paper', drafting?.origin)) ? 'Continue your paper' : 'Write a paper'}</button>
                                    {/* Drafts begun from a publication's menu, which open with what they state. */}
                                    {!drafting && relatedDrafts(drafts).map(each => (
                                        <span key={each.key}>
                                            {' '}
                                            <button
                                                className="quiet"
                                                title={each.origin.target}
                                                onClick={() => {
                                                    setDrafting(now => ({ relations: each.relations, retraction: each.origin.relation === 'retracts', n: (now?.n ?? 0) + 1, origin: each.origin }));
                                                    setWriting(each.kind === 'post' ? false : each.kind);
                                                }}
                                            >
                                                Continue your {RELATED_DRAFTS[each.origin.relation] ?? 'draft'}{each.kind === 'post' ? '' : ` (${each.kind})`}
                                            </button>
                                        </span>
                                    ))}
                                </p>
                            </>
                        )}
                        {!author && may(me, 'memeplex:post') && writing && (
                            <ArticleComposer
                                key={`${writing} ${drafting?.n ?? 0}`}
                                draftKey={timelineDraft(writing === 'paper' ? 'paper' : 'article', drafting?.origin)}
                                paper={writing === 'paper'}
                                store={api.file}
                                relating={{ api, initial: drafting?.relations ?? [] }}
                                onCancel={() => { setWriting(false); setDrafting(null); }}
                                onPublish={async ({ coauthors, relations = [], ...article }) => {
                                    // A paper lists its authors, its publisher first.
                                    const did = await api.publish(writing === 'paper'
                                        ? { kind: 'paper', ...article, authors: [me.did, ...(coauthors ?? []).filter(each => each !== me.did)], ...relationsField(relations) }
                                        : { kind: 'post', ...article, ...relationsField(relations) });

                                    setWaiting(current => [...current, { did, title: article.title, ...(article.subtitle ? { subtitle: article.subtitle } : {}), ...(writing === 'paper' ? { paper: true } : {}) }]);
                                    setWriting(false);
                                    setDrafting(null);
                                    list(writing === 'paper' ? 'papers' : 'articles');
                                }}
                            />
                        )}

                        {!author && (
                            <Tabs label="What of the timeline is listed" tabs={timelineTabs(aside)} selected={listing as Tab} onSelect={list} panel="timeline-list" />
                        )}
                        <section id={author ? 'author-list' : 'timeline-list'} role="tabpanel" aria-label={HEADINGS[listing]}>
                            <h2>{author ? HEADINGS[listing] : freshCount ? `Timeline (${freshCount} new)` : 'Timeline'} <button className="quiet" onClick={() => { api.reread(); loadTimeline(); }}>Refresh</button></h2>
                            {told.map((each, index) => <p key={index} role="alert" className="error">{each}</p>)}
                            {pending.map(each => <Awaited key={each.did} entry={each} author={me.did} onDismiss={dismiss} />)}
                            {author === me.did && listing === 'collections' && may(me, 'memeplex:collection') && !collecting && (
                                <p><button className="quiet" onClick={() => setCollecting(true)}>New collection</button></p>
                            )}
                            {author === me.did && listing === 'collections' && may(me, 'memeplex:collection') && collecting && (
                                <CollectionEditor
                                    api={api}
                                    me={me}
                                    onDone={(made, failed) => {
                                        setCollecting(false);
                                        if (made) {
                                            setWaiting(current => [...current, { did: made.did, title: made.title, collection: true }]);
                                        }
                                        if (failed) {
                                            setTold(current => [...current, failed]);
                                        }
                                    }}
                                />
                            )}
                            {timeline === null && <p className="muted">Loading…</p>}
                            {listed?.length === 0 && pending.length === 0 && boosts.length === 0 && blockers.length === 0 && <p className="muted">Nothing here yet.</p>}
                            <Reads.Provider value={refreshes}>{boosts.map(each => (each.text !== undefined
                                // A quote post is the reader's writing, shown as their post is.
                                ? <Post key={each.did} publication={boostIn(each, me)} waiting />
                                : (
                                    <Boost
                                        key={each.did}
                                        publication={boostIn(each, me)}
                                        target={{ did: each.target, version: each.version }}
                                        waiting
                                        onOpen={setOpen}
                                        // A boost being moved is not this site's to take back.
                                        onWithdraw={moving.where.has(each.did) ? undefined : () => unboost(each.did, each.target)}
                                    />
                                )))}{listing === 'feeds' && author ? listed?.map(each => <FeedItem key={each.did} publication={each} />) : listing === 'collections' && author
                                ? listed?.map(each => (
                                    <CollectionItem
                                        key={each.did}
                                        publication={each.did && edits[each.did] ? pendingAs(each, edits[each.did]) : each}
                                        waiting={Boolean(each.did && edits[each.did])}
                                    />
                                ))
                                : listed?.map(each => (
                                    <Post
                                        key={each.did}
                                        publication={each.did && edits[each.did] ? pendingAs(each, edits[each.did]) : each}
                                        waiting={Boolean(each.did && edits[each.did])}
                                        unread={!author && fresh.dids.has(each.did ?? '')}
                                        answers
                                        // A listed reply is opened in its thread, at the reply.
                                        onOpen={opened => (opened.did === each.did ? opening(each, true) : setOpen(opened))}
                                        undo={heldHere(each) && each.memeplex && boosted(each.memeplex)
                                            ? () => unboost(each.did!, boosted(each.memeplex!)!.did)
                                            : undefined}
                                    />
                                ))}</Reads.Provider>
                            {timeline && fetched < total && blockers.length === 0 && (
                                <button className="quiet" onClick={() => loadTimeline({ shown: timeline, from: fetched })}>Older</button>
                            )}
                        </section>
                    </>
                )}
            </main>
        </Ways>
    );
}

// A visitor's pages, or a signed-in user's once their feeds are read.
const Pages = (props: ReaderProps) => (props.me === VISITOR ? <Visiting {...props} /> : <Signed {...props} />);

export default function App({ api, pollMs = 3000 }: { api: Api; pollMs?: number }) {
    const reading = useMemo(() => ({ at: api.revision, now: api.publication, body: api.body }), [api]);
    // Each identity is asked about once, however many of its posts are shown.
    const people = useMemo(() => {
        const asked = new Map<string, Promise<Person>>();

        return (did: string) => {
            let answer = asked.get(did);

            if (!answer) {
                answer = api.identity(did).catch(() => ({}));
                asked.set(did, answer);
            }

            return answer;
        };
    }, [api]);
    // The web wallet the site names, read from the page's head once.
    const [wallet] = useState(walletNamed);
    // The site's default feed, read from the page's head once. Where the site
    // names one, its featured authors and its labellers are not used.
    const [siteFeed] = useState(feedNamed);
    // The authors the site features, read from the page's head once.
    const [featured] = useState(() => (siteFeed ? [] : featuredNamed()));
    // The site's defaults for a new feed: its labellers, or its feed.
    const [site] = useState<SiteDefaults>(() => (siteFeed ? { labellers: [], feed: siteFeed } : { labellers: labellersNamed() }));
    const [me, setMe] = useState<Me | null | undefined>(undefined);
    const [error, setError] = useState('');
    // Counts sign-outs, so that an answer about who was signed in before one is
    // not taken for who is signed in after it.
    const sessions = useRef(0);
    const [session, setSession] = useState(0);

    // Counts the reads of who is signed in, so that of two under way the later
    // one's answer stands.
    const checks = useRef(0);

    const loadMe = useCallback(async () => {
        const mine = sessions.current;
        const check = checks.current += 1;
        const current = () => mine === sessions.current && check === checks.current;

        try {
            const read = await api.me() ?? null;

            if (current()) {
                setMe(read);
                setError('');
            }

            return true;
        }
        catch (failure) {
            // The service did not say the reader is signed out, so someone who
            // was signed in still is, and keeps the way to sign out.
            if (current()) {
                setMe(known => known ?? null);
                setError(message(failure));
            }

            return false;
        }
    }, [api]);

    useEffect(() => { loadMe(); }, [loadMe]);

    if (me === undefined) {
        return <main><Title /><p className="muted">Loading…</p></main>;
    }

    return (
        <Wallet.Provider value={wallet}>
            <Avatars.Provider value={api.avatar}>
                <People.Provider value={people}>
                    <Publications.Provider value={reading}>
                        {error && <p role="alert" className="error">{error}</p>}
                        {/* Someone who has not signed in reads what an address names.
                            Once the service has signed this browser in, whatever a
                            read of the grant says next, they are shown as signed in. */}
                        <Pages
                            key={`${session} ${me?.did ?? ''}`}
                            api={api}
                            me={me ?? VISITOR}
                            pollMs={pollMs}
                            featured={featured}
                            site={site}
                            onSignedIn={did => { setMe({ did }); loadMe(); }}
                            onCheck={loadMe}
                            onSignedOut={() => {
                                sessions.current += 1;
                                setSession(sessions.current);
                                setMe(null);
                                setError('');
                            }}
                        />
                        <ImageViewer />
                    </Publications.Provider>
                </People.Provider>
            </Avatars.Provider>
        </Wallet.Provider>
    );
}
