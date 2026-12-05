import { equal } from './runtime.js';
import { PERMITTED_REGISTRIES, authorityAt, positionOn, readGrant } from './grant.js';
import { validateObject } from './validate.js';
import type { Authority, Grant, Position, ResolvedVersion } from './grant.js';
import type { Kind, Validity } from './validate.js';
import type { Unchained } from './chain.js';

// Which versions of an object are attributed to its author, and what the object
// publishes as a result: docs/plans/memeplex-1436.md, "One rule for publication".
//
// The evidence is the versions of the object's DID and the versions of the DID of
// each grant its versions name, all as a Gatekeeper resolves them. An object that
// names no grant is one its author publishes under their own key, and there are
// no grant versions to hand over for it.

export type Unattributed =
    // The first version is not an asset holding an object.
    | 'not-an-object'
    // The version's `memeplex` is not valid. `validity` says how.
    | 'invalid'
    // The versions of the grant a version names were not handed over, or
    // versions were handed over of a grant that no version of the object names.
    | 'grant-mismatch'
    // The grant confers nothing. `grant` says why.
    | 'grant-void'
    // The grant's user is not the object's `author`.
    | 'author'
    // The creation's controller is not the grant's client or, for an object
    // that names no grant, not its author.
    | 'publisher'
    // The object is not on the grant's registry or, for an object that names no
    // grant, not on a permitted registry.
    | 'registry'
    // The object was created with `validUntil`, or gained one.
    | 'expires-by-registration'
    // An update changed `author`, `kind`, `target`, `continues` or
    // `continuesVersion`, or the registry; or changed the controller or `grant`
    // and is not a handover: something else changed too, or the controller is
    // neither the author with no grant nor the client of the grant it names.
    | 'identity'
    // The grant confers no authority at the version's position. `authority` says why.
    | 'authority'
    // An earlier version is not attributed, and attribution is a prefix.
    | 'follows-unattributed'
    // Only in the publication of a chain (`chains`): the object was continued,
    // and this version is not anchored before its successor's creation, or
    // follows one that is not.
    | 'continued';

export type VersionOutcome =
    | { outcome: 'attributed'; position: Position }
    // The version, or one before it, or the grant's creation, is not anchored on
    // the object's registry yet.
    | { outcome: 'pending' }
    | { outcome: 'unattributed'; reason: Unattributed; validity?: Validity; grant?: string; authority?: Authority }
    // The version, or one before it, states a `v` this verifier does not know. It
    // is neither attributed nor rejected.
    | { outcome: 'unsupported' };

export type Version = VersionOutcome & {
    // The version's `versionId`.
    opid?: string;
    // What made the version: its creation, an update or its deletion.
    type: 'create' | 'update' | 'delete';
    // Only in the publication of a chain: the DID of the object the version is of.
    did?: string;
};

export interface Publication {
    // What the last attributed version makes of the object.
    //
    // 'published': it is a creation or an update, and `memeplex` is what to show.
    // 'withdrawn': it is a deletion. A tombstone, no longer counted.
    // 'pending':   nothing is attributed yet and the creation may still be.
    // 'none':      the creation is not attributed and cannot become so.
    // 'unsupported': the creation states a `v` this verifier does not know.
    state: 'published' | 'withdrawn' | 'pending' | 'none' | 'unsupported';
    // The object's DID. For a chain, the DID of its first object, which
    // identifies the publication.
    did?: string;
    // One for each version of the object, in order. For a chain, those of each
    // object in it, in the order of the chain.
    versions: Version[];
    // The index in `versions` of the last attributed version.
    current?: number;
    // The object as published or, when withdrawn, as it last was.
    memeplex?: Record<string, any>;
    // Only for a chain (`chains`): the DIDs of its objects, first to last, and
    // the last, its head, which holds the version shown.
    chain?: string[];
    head?: string;
    // Only for an object that names one it continues and is not part of that
    // object's publication: why. Its state is then 'none'.
    continuation?: Unchained;
}

type Check = Extract<VersionOutcome, { outcome: 'unattributed' | 'pending' | 'unsupported' }> | undefined;
const failed = (reason: Unattributed, detail: Partial<Extract<VersionOutcome, { outcome: 'unattributed' }>> = {}): Check =>
    ({ outcome: 'unattributed', reason, ...detail });

// Who holds an object, and where: what every version of it is held to, from
// its creation or from the handover that gave it to that holder.
//
// An object that names a grant is held by the grant's client on the grant's
// registry, at positions inside the grant's authority. One that names none is
// held by its author under their own key, on the registry it was created on,
// at any position there.
interface Publisher {
    controller: string;
    // The grant the object names while it is held this way, or none for the
    // author's own key.
    grant?: string;
    registry: string;
    // The version's position, or why it has none that counts. With a kind, for
    // the object's creation.
    at(version: ResolvedVersion, kind?: Kind): Check | Position;
}

function underGrant(did: string, grant: Extract<Grant, { status: 'valid' | 'pending' }>): Publisher {
    return {
        controller: grant.client,
        grant: did,
        registry: grant.registry,
        at(version, kind) {
            const at = positionOn(version, grant.registry);

            // A grant whose creation is not anchored confers nothing yet.
            if (!at || grant.status === 'pending') {
                return { outcome: 'pending' };
            }

            const authority = authorityAt(grant, at, kind);

            return authority === 'permitted' ? at : failed('authority', { authority });
        },
    };
}

function underOwnKey(author: string, registry: string): Publisher {
    return {
        controller: author,
        registry,
        at: version => positionOn(version, registry) ?? { outcome: 'pending' },
    };
}

// The parts of an object that every version has to keep. `grant` changes only
// in a handover.
const identity = ({ author, kind, target, continues, continuesVersion }: Record<string, any>) =>
    ({ author, kind, target, continues, continuesVersion });

// Everything a handover keeps: all of the object but its `grant`.
const withoutGrant = ({ grant, ...rest }: Record<string, any>) => { void grant; return rest; };

const memeplexOf = (version: ResolvedVersion | undefined): Record<string, any> | undefined => {
    const data = version?.didDocumentData;

    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>).memeplex : undefined;
};

// The DIDs of the grants that an object's versions name, in the order they
// first appear: the grants whose versions `attribute` is handed.
export function namedGrants(object: ResolvedVersion[]): string[] {
    const named = new Set<string>();

    for (const version of object) {
        const grant = memeplexOf(version)?.grant;

        if (typeof grant === 'string') {
            named.add(grant);
        }
    }

    return [...named];
}

// `grants` holds the versions of each grant the object's versions name
// (`namedGrants`), each history oldest first.
export function attribute(object: ResolvedVersion[], grants: ResolvedVersion[][]): Publication {
    const versions: Version[] = object.map((version, index) => ({
        outcome: 'pending',
        ...(version.didDocumentMetadata?.versionId ? { opid: version.didDocumentMetadata.versionId } : {}),
        type: index === 0 ? 'create' : version.didDocumentMetadata?.deactivated ? 'delete' : 'update',
    }));
    // Every version from an index on shares an outcome, since attribution is a prefix.
    const rest = (from: number, outcome: VersionOutcome) => {
        for (let index = from; index < versions.length; index++) {
            const { opid, type } = versions[index];
            versions[index] = { ...outcome, ...(opid ? { opid } : {}), type };
        }
    };
    const ends = (index: number, check: NonNullable<Check>) => {
        rest(index, check);
        if (check.outcome === 'unattributed') {
            rest(index + 1, { outcome: 'unattributed', reason: 'follows-unattributed' });
        }
    };

    const named = namedGrants(object);
    const held = new Map<string, ResolvedVersion[]>();
    let unnamed = false;

    for (const history of grants) {
        const did = history[0]?.didDocument?.id;

        if (history.length === 0) {
            continue;
        }
        if (did === undefined || !named.includes(did)) {
            unnamed = true;
        }
        else {
            held.set(did, history);
        }
    }

    // Who a version states holds the object: its author, when it names no
    // grant, or the client of the grant it names. `wrong` is the reason for a
    // controller that is neither.
    const holder = (stated: Record<string, any>, controller: string | undefined, registry: string | undefined, wrong: Unattributed): Check | Publisher => {
        if (stated.grant === undefined) {
            if (controller !== stated.author) {
                return failed(wrong);
            }
            if (!PERMITTED_REGISTRIES.some(permitted => permitted === registry)) {
                return failed('registry');
            }

            return underOwnKey(stated.author, registry!);
        }

        const history = held.get(stated.grant);

        if (!history) {
            return failed('grant-mismatch');
        }

        const grant = readGrant(history);

        if (grant.status === 'unsupported') {
            return { outcome: 'unsupported' };
        }
        if (grant.status === 'void') {
            return failed('grant-void', { grant: grant.reason });
        }
        if (grant.user !== stated.author) {
            return failed('author');
        }
        if (controller !== grant.client) {
            return failed(wrong);
        }
        if (registry !== grant.registry) {
            return failed('registry');
        }

        return underGrant(stated.grant, grant);
    };

    const creation = object[0];
    let memeplex = memeplexOf(creation);
    let current: number | undefined;
    let publisher: Publisher | undefined;

    const first = ((): Check | Position => {
        if (!creation || creation.didDocumentRegistration?.type !== 'asset' || memeplex === undefined) {
            return failed('not-an-object');
        }

        const validity = validateObject(memeplex);

        if (validity === 'unsupported') {
            return { outcome: 'unsupported' };
        }
        if (validity !== 'valid') {
            return failed('invalid', { validity });
        }
        if (unnamed) {
            return failed('grant-mismatch');
        }

        const found = holder(memeplex, creation.didDocument?.controller, creation.didDocumentRegistration.registry, 'publisher');

        if (!found || 'outcome' in found) {
            return found;
        }
        if (creation.didDocumentRegistration.validUntil !== undefined) {
            return failed('expires-by-registration');
        }

        publisher = found;
        return publisher.at(creation, memeplex.kind);
    })();

    if (first && 'outcome' in first) {
        ends(0, first);
    }
    else if (first && publisher) {
        versions[0] = { ...versions[0], outcome: 'attributed', position: first };
        current = 0;

        let holding: Publisher = publisher;

        for (let index = 1; index < object.length; index++) {
            const version = object[index];
            const controller = version.didDocument?.controller;
            const registry = version.didDocumentRegistration?.registry;
            let next = memeplex;
            let check: Check | Position;
            let to: Publisher = holding;

            // A deletion takes its identity from the version before it and has no
            // data of its own to check.
            if (version.didDocumentMetadata?.deactivated) {
                check = holding.at(version);
            }
            else {
                next = memeplexOf(version);

                const validity = validateObject(next);

                if (validity === 'unsupported') {
                    check = { outcome: 'unsupported' };
                }
                else if (validity !== 'valid') {
                    check = failed('invalid', { validity });
                }
                else if (version.didDocumentRegistration?.validUntil !== undefined) {
                    check = failed('expires-by-registration');
                }
                else if (!equal(identity(next!), identity(memeplex!)) || registry !== holding.registry) {
                    check = failed('identity');
                }
                // An edit: the same holder, under the same grant or none.
                else if (controller === holding.controller && next!.grant === memeplex!.grant) {
                    check = holding.at(version);
                }
                // A handover: another holder (the controller, the grant or
                // both) and nothing else changed. It is checked as the first
                // version under its new holder, and needs no authority from
                // the old.
                else {
                    const found = equal(withoutGrant(next!), withoutGrant(memeplex!))
                        ? holder(next!, controller, registry, 'identity')
                        : failed('identity');

                    if (found && !('outcome' in found)) {
                        to = found;
                        check = to.at(version);
                    }
                    else {
                        check = found;
                    }
                }
            }

            if (check && 'outcome' in check) {
                ends(index, check);
                break;
            }

            versions[index] = { ...versions[index], outcome: 'attributed', position: check as Position };
            current = index;
            memeplex = next;
            holding = to;
        }
    }

    const did = creation?.didDocument?.id === undefined ? {} : { did: creation.didDocument.id };

    if (current === undefined) {
        const outcome = versions[0]?.outcome;
        const state = outcome === 'pending' || outcome === 'unsupported' ? outcome : 'none';

        return { state, ...did, versions };
    }

    return {
        state: versions[current].type === 'delete' ? 'withdrawn' : 'published',
        ...did,
        versions,
        current,
        memeplex,
    };
}
