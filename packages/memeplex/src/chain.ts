import { equal } from './runtime.js';
import { precedes } from './grant.js';
import type { ResolvedVersion } from './grant.js';
import type { Publication, Version } from './attribution.js';

// Publications that continue across objects: docs/plans/memeplex-1436.md,
// "Continuing a publication".
//
// An object continues another when its creation names it in `continues`, with a
// version of it in `continuesVersion`. Of the continuations of an object that
// count, the earliest is its successor, and the original and its successor are
// one publication. A successor can have a successor of its own, so a
// publication is a chain of objects. Its first object's DID identifies it, and
// its last object, the head, holds the version it shows.
//
// The evidence is each object's versions and the publication `attribute`
// derives from them. Nothing here reads a grant: whether a continuation counts
// depends on its own attribution, its original's, and the two objects'
// creations.

// One object as these rules read it: the versions of its DID, oldest first,
// and the publication `attribute` derives from them and the versions of the
// grants they name.
export interface Attributed {
    versions: ResolvedVersion[];
    publication: Publication;
}

// Why an object whose creation is attributed, and that names an object it
// continues, is not part of that object's publication.
export type Unchained =
    // The object it names is not among those given, or is not part of a
    // publication: its creation is not attributed, or it is itself a
    // continuation that is not part of one.
    | 'original'
    // The version it names is not an attributed creation or update of the
    // object it names.
    | 'version'
    // Its `author`, `kind` or `target` is not that object's.
    | 'identity'
    // It was not created on that object's registry.
    | 'registry'
    // Its creation is not anchored after the version it names.
    | 'position'
    // It counts, but the object it names has an earlier continuation that
    // counts, which is that object's successor.
    | 'not-successor';

const memeplexOf = (version: ResolvedVersion | undefined): Record<string, any> | undefined => {
    const data = version?.didDocumentData;

    return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, any>).memeplex : undefined;
};

// The object and version an object's creation says it continues.
export function continuesOf(versions: ResolvedVersion[]): { did: string; version: string } | undefined {
    const created = memeplexOf(versions[0]);

    return created && typeof created.continues === 'string' && typeof created.continuesVersion === 'string'
        ? { did: created.continues, version: created.continuesVersion }
        : undefined;
}

const identity = ({ author, kind, target }: Record<string, any>) => ({ author, kind, target });
const registryOf = (object: Attributed) => object.versions[0]?.didDocumentRegistration?.registry;

// Why a continuation whose creation is attributed does not count against the
// object it names, or nothing when it counts. Whether that object is part of
// a publication, and whether it has an earlier successor, are not judged here.
function standing(original: Attributed | undefined, continuation: Attributed): Unchained | undefined {
    const named = continuesOf(continuation.versions);
    const start = continuation.publication.versions[0];

    if (!named || start?.outcome !== 'attributed') {
        return 'original';
    }
    if (!original || original.publication.current === undefined || original.publication.did !== named.did) {
        return 'original';
    }

    const version = original.publication.versions.find(each => each.opid === named.version);

    if (!version || version.outcome !== 'attributed' || version.type === 'delete') {
        return 'version';
    }
    if (!equal(identity(memeplexOf(original.versions[0])!), identity(memeplexOf(continuation.versions[0])!))) {
        return 'identity';
    }
    if (registryOf(original) !== registryOf(continuation)) {
        return 'registry';
    }
    if (!precedes(version.position, start.position)) {
        return 'position';
    }

    return undefined;
}

const createdAt = (object: Attributed) => {
    const start = object.publication.versions[0];

    return start.outcome === 'attributed' ? start.position : undefined;
};

// The DID of the successor of `original` among `continuations`: of those that
// name it and count, the earliest by the position of its creation. Of two or
// more that no other precedes (unordered with each other: equal ordinals, or
// one in the same block lacks a part of its ordinal), the one with the lowest
// DID. It is chosen by creations alone, so what becomes of the successor
// later, a withdrawal or versions that are not attributed, does not change it.
export function successor(original: Attributed, continuations: Attributed[]): string | undefined {
    const counting = continuations.filter(each => each.publication.did !== undefined && standing(original, each) === undefined);
    const earliest = counting.filter(each => !counting.some(other => precedes(createdAt(other)!, createdAt(each)!)));

    return earliest.map(each => each.publication.did!).sort()[0];
}

// The publication of a chain: the versions of each object up to its
// successor's creation, then the next object's, and the head's as `attribute`
// gives them. A version of an object that has a successor counts only if it
// is attributed and anchored before the successor's creation, as do the
// attributed versions before it; one at the same position, or unordered with
// it, does not.
function joined(members: Attributed[]): Publication {
    if (members.length === 1) {
        return members[0].publication;
    }

    const versions: Version[] = [];

    members.forEach((member, place) => {
        const cut = place + 1 < members.length ? createdAt(members[place + 1]) : undefined;
        const did = member.publication.did!;
        let continued = false;

        for (const version of member.publication.versions) {
            continued = continued || (cut !== undefined && version.outcome === 'attributed' && !precedes(version.position, cut));

            if (continued && version.outcome === 'attributed') {
                versions.push({ outcome: 'unattributed', reason: 'continued', ...(version.opid ? { opid: version.opid } : {}), type: version.type, did });
            }
            else {
                versions.push({ ...version, did });
            }
        }
    });

    const head = members.at(-1)!.publication;

    return {
        state: head.state,
        did: members[0].publication.did,
        versions,
        current: versions.length - head.versions.length + head.current!,
        memeplex: head.memeplex,
        chain: members.map(member => member.publication.did!),
        head: head.did,
    };
}

// The publication each object given belongs to, by its DID.
//
// An object that names no object it continues, and whose creation is
// attributed, begins a publication, which goes on to its successor, if it has
// one, and so on. Each object of a chain of more than one gets the publication
// of the chain. An object whose creation is attributed and that names an
// object it continues, but is not in that object's publication, publishes
// nothing: its state is 'none', with `continuation` saying why. An object
// whose creation is not attributed gets its publication as `attribute` gave it.
//
// Everything is decided from the objects given, in whatever order they are
// given. A caller gives the objects of a chain and every object that names one
// of them; one that is left out cannot be found to be an earlier successor.
export function chains(objects: Attributed[]): Map<string, Publication> {
    const byDid = new Map<string, Attributed>();
    const naming = new Map<string, Attributed[]>();
    const found = new Map<string, Publication>();

    for (const object of objects) {
        if (object.publication.did !== undefined) {
            byDid.set(object.publication.did, object);
        }
    }
    for (const object of byDid.values()) {
        const named = continuesOf(object.versions);

        if (named) {
            const bucket = naming.get(named.did);

            if (bucket) {
                bucket.push(object);
            }
            else {
                naming.set(named.did, [object]);
            }
        }
    }

    for (const [did, root] of byDid) {
        if (continuesOf(root.versions) || root.publication.current === undefined) {
            continue;
        }

        const members = [root];
        const seen = new Set([did]);

        for (;;) {
            const last = members.at(-1)!;
            const next = successor(last, naming.get(last.publication.did!) ?? []);

            if (next === undefined || seen.has(next)) {
                break;
            }
            members.push(byDid.get(next)!);
            seen.add(next);
        }

        const publication = joined(members);

        for (const member of members) {
            found.set(member.publication.did!, publication);
        }
    }

    for (const [did, object] of byDid) {
        if (found.has(did)) {
            continue;
        }
        if (object.publication.current === undefined) {
            found.set(did, object.publication);
            continue;
        }

        const named = continuesOf(object.versions)!;
        const chained = found.get(named.did)?.current !== undefined;

        found.set(did, {
            state: 'none',
            did,
            versions: object.publication.versions,
            continuation: chained ? standing(byDid.get(named.did), object) ?? 'not-successor' : 'original',
        });
    }

    return found;
}
