import { equal } from './runtime.js';
import { PERMITTED_REGISTRIES, authorityAt, positionOn, readGrant } from './grant.js';
import { validateObject } from './validate.js';
import type { Authority, Grant, Position, ResolvedVersion } from './grant.js';
import type { Kind, Validity } from './validate.js';

// Which versions of an object are attributed to its author, and what the object
// publishes as a result: docs/plans/memeplex-1436.md, "One rule for publication".
//
// The evidence is the versions of the object's DID and the versions of the DID of
// the grant it names, both as a Gatekeeper resolves them. An object that names no
// grant is one its author publishes under their own key, and there are no grant
// versions to hand over.

export type Unattributed =
    // The first version is not an asset holding an object.
    | 'not-an-object'
    // The version's `memeplex` is not valid. `validity` says how.
    | 'invalid'
    // The grant versions handed over are not those of the grant the object names,
    // or the object names no grant and grant versions were handed over.
    | 'grant-mismatch'
    // The grant confers nothing. `grant` says why.
    | 'grant-void'
    // The grant's user is not the object's `author`.
    | 'author'
    // The asset's controller is not the grant's client or, for an object that
    // names no grant, not its author.
    | 'publisher'
    // The object is not on the grant's registry or, for an object that names no
    // grant, not on a permitted registry.
    | 'registry'
    // The object was created with `validUntil`, or gained one.
    | 'expires-by-registration'
    // An update changed `author`, `kind`, `grant` or `target`, the controller or
    // the registry.
    | 'identity'
    // The grant confers no authority at the version's position. `authority` says why.
    | 'authority'
    // An earlier version is not attributed, and attribution is a prefix.
    | 'follows-unattributed';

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
    // The object's DID.
    did?: string;
    // One for each version of the object, in order.
    versions: Version[];
    // The index in `versions` of the last attributed version.
    current?: number;
    // The object as published or, when withdrawn, as it last was.
    memeplex?: Record<string, any>;
}

type Check = Extract<VersionOutcome, { outcome: 'unattributed' | 'pending' | 'unsupported' }> | undefined;
const failed = (reason: Unattributed, detail: Partial<Extract<VersionOutcome, { outcome: 'unattributed' }>> = {}): Check =>
    ({ outcome: 'unattributed', reason, ...detail });

// Who publishes an object, and where: what every version of it is held to.
//
// An object that names a grant is published by the grant's client on the
// grant's registry, at positions inside the grant's authority. One that names
// none is published by its author under their own key, on the registry it was
// created on, at any position there.
interface Publisher {
    controller: string;
    registry: string;
    // The version's position, or why it has none that counts. With a kind, for
    // the object's creation.
    at(version: ResolvedVersion, kind?: Kind): Check | Position;
}

function underGrant(grant: Extract<Grant, { status: 'valid' }>): Publisher {
    return {
        controller: grant.client,
        registry: grant.registry,
        at(version, kind) {
            const at = positionOn(version, grant.registry);

            if (!at) {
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

// The parts of an object that every version has to keep.
const identity = ({ author, kind, grant, target }: Record<string, any>) => ({ author, kind, grant, target });

const memeplexOf = (version: ResolvedVersion | undefined): Record<string, any> | undefined => {
    const data = version?.didDocumentData;

    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>).memeplex : undefined;
};

export function attribute(object: ResolvedVersion[], grantVersions: ResolvedVersion[]): Publication {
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

        const registry = creation.didDocumentRegistration.registry;
        const grantDid = grantVersions[0]?.didDocument?.id;

        // An object that names no grant is its author's own, and is handed
        // over with no grant versions.
        if (memeplex.grant === undefined) {
            if (grantVersions.length > 0) {
                return failed('grant-mismatch');
            }
            if (creation.didDocument?.controller !== memeplex.author) {
                return failed('publisher');
            }
            if (!PERMITTED_REGISTRIES.some(permitted => permitted === registry)) {
                return failed('registry');
            }
            if (creation.didDocumentRegistration.validUntil !== undefined) {
                return failed('expires-by-registration');
            }

            publisher = underOwnKey(memeplex.author, registry!);
            return publisher.at(creation, memeplex.kind);
        }

        const grant = readGrant(grantVersions);

        if (grantDid === undefined || grantDid !== memeplex.grant) {
            return failed('grant-mismatch');
        }
        if (grant.status === 'unsupported') {
            return { outcome: 'unsupported' };
        }
        if (grant.status === 'void') {
            return failed('grant-void', { grant: grant.reason });
        }
        if (grant.user !== memeplex.author) {
            return failed('author');
        }
        if (creation.didDocument?.controller !== grant.client) {
            return failed('publisher');
        }
        if (registry !== grant.registry) {
            return failed('registry');
        }
        if (creation.didDocumentRegistration.validUntil !== undefined) {
            return failed('expires-by-registration');
        }
        if (grant.status === 'pending') {
            return { outcome: 'pending' };
        }

        publisher = underGrant(grant);
        return publisher.at(creation, memeplex.kind);
    })();

    if (first && 'outcome' in first) {
        ends(0, first);
    }
    else if (first && publisher) {
        versions[0] = { ...versions[0], outcome: 'attributed', position: first };
        current = 0;

        for (let index = 1; index < object.length; index++) {
            const version = object[index];
            let next = memeplex;
            let check: Check | Position;

            // A deletion takes its identity from the version before it and has no
            // data of its own to check.
            if (version.didDocumentMetadata?.deactivated) {
                check = publisher.at(version);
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
                else if (!equal(identity(next!), identity(memeplex!))
                    || version.didDocument?.controller !== publisher.controller
                    || version.didDocumentRegistration?.registry !== publisher.registry) {
                    check = failed('identity');
                }
                else {
                    check = publisher.at(version);
                }
            }

            if (check && 'outcome' in check) {
                ends(index, check);
                break;
            }

            versions[index] = { ...versions[index], outcome: 'attributed', position: check as Position };
            current = index;
            memeplex = next;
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
