import type { DidCidDocument, GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { IDInfo, WalletFile } from '@didcid/keymaster/types';

// The largest operation a Gatekeeper accepts by default, measured as the length
// of its JSON. A backup is a single create operation, so it must fit.
export const BACKUP_LIMIT = 64 * 1024;

// The data field of a backup asset that holds a backup without `owned` lists.
// Keymasters before it read only `backup`, so they find no backup in such an
// asset and refuse it instead of restoring identities with empty lists.
export const BACKUP_FIELD = 'backupV2';
export const LEGACY_BACKUP_FIELD = 'backup';

function withoutOwned(id: IDInfo): IDInfo {
    const { owned: _owned, ...rest } = id;
    return rest as IDInfo;
}

// What a wallet backup encrypts: a copy of the wallet with each identity's
// `owned` list left out and everything else kept. The wallet is not changed.
// A backup is version 2 even when the wallet keeps its lists in an owned
// store (version 3), since a backup never holds the lists either way.
export function walletForBackup(wallet: WalletFile): WalletFile {
    const ids: Record<string, IDInfo> = {};
    for (const [name, id] of Object.entries(wallet.ids ?? {})) {
        ids[name] = withoutOwned(id);
    }
    return { ...wallet, ...(wallet.version === 3 && { version: 2 }), ids };
}

// What an identity backup encrypts: its name and a copy of its IDInfo without `owned`.
export function idForBackup(name: string, id: IDInfo): { name: string; id: IDInfo } {
    return { name, id: withoutOwned(id) };
}

// The encrypted backup in a backup asset's data, and whether it is the older
// form that still carries `owned` lists.
export function backupIn(data: unknown): { payload: string; legacy: boolean } | null {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return null;
    }
    const fields = data as Record<string, unknown>;
    if (typeof fields[BACKUP_FIELD] === 'string') {
        return { payload: fields[BACKUP_FIELD] as string, legacy: false };
    }
    if (typeof fields[LEGACY_BACKUP_FIELD] === 'string') {
        return { payload: fields[LEGACY_BACKUP_FIELD] as string, legacy: true };
    }
    return null;
}

// The length of the JSON of the create operation that stores `payload` under
// `field`, with a proof of the usual shape. The Gatekeeper measures the same
// thing; this is exact for a wallet backup and a few characters over for an
// identity backup, which also names a block.
export function backupOperationSize(payload: string, controller: string, registry: string, blockid?: string): number {
    const operation = {
        type: 'create',
        created: new Date(0).toISOString(),
        ...(blockid !== undefined && { blockid }),
        registration: { version: 1, type: 'asset', registry },
        controller,
        data: { [BACKUP_FIELD]: payload },
        proof: {
            type: 'DataIntegrityProof',
            cryptosuite: 'archon-ecdsa-secp256k1-jcs-2026',
            created: new Date(0).toISOString(),
            verificationMethod: `${controller}#key-1`,
            proofPurpose: 'capabilityInvocation',
            proofValue: 'x'.repeat(86),
        },
    };
    return JSON.stringify(operation).length;
}

function sizeOf(value: unknown): number {
    return JSON.stringify(value)?.length ?? 0;
}

// The field that takes the most space in a wallet backup, named by its path,
// such as `ids.Alice.dmail` or `aliases`.
export function largestWalletField(wallet: WalletFile): string {
    let largest = { path: '', size: -1 };
    const consider = (path: string, value: unknown) => {
        const size = sizeOf(value);
        if (size > largest.size) {
            largest = { path, size };
        }
    };
    for (const [key, value] of Object.entries(wallet)) {
        if (key !== 'ids') {
            consider(key, value);
        }
    }
    for (const [name, id] of Object.entries(wallet.ids ?? {})) {
        for (const [field, value] of Object.entries(id)) {
            consider(`ids.${name}.${field}`, value);
        }
    }
    return largest.path;
}

// The field of an identity that takes the most space in its backup.
export function largestIdField(id: IDInfo): string {
    let largest = { field: '', size: -1 };
    for (const [field, value] of Object.entries(id)) {
        const size = sizeOf(value);
        if (size > largest.size) {
            largest = { field, size };
        }
    }
    return largest.field;
}

// Whether a DID in a wallet's or an old backup's `owned` list may stay in an
// identity's rebuilt list. A DID that does not resolve (`null`, or an error in
// the resolution) is kept, since the node may not have synced it yet. One that
// resolves must pass the controller index's rules: controlled by the identity,
// not deactivated and without `validUntil`.
export function vouchedFor(controller: string, doc: DidCidDocument | null): boolean {
    if (!doc || doc.didResolutionMetadata?.error) {
        return true;
    }
    if (doc.didDocumentMetadata?.deactivated) {
        return false;
    }
    if (doc.didDocumentRegistration?.validUntil) {
        return false;
    }
    return doc.didDocument?.controller === controller;
}

export interface OwnedSources {
    // Every asset the controller index lists for the identity, or undefined
    // when the index could not be read.
    index?: string[];
    // Lists that are kept only where `vouchedFor` allows: the current wallet's
    // list for the identity and an old backup's list.
    lists: string[][];
    // The resolution of each DID in `lists` that the index does not list, or
    // `null` where resolution failed.
    documents: Record<string, DidCidDocument | null>;
    revoking?: string[];
}

// An identity whose `owned` list a recovery rebuilds: its sources other than
// the index, and the list it holds until the rebuild finishes.
export interface OwnedTarget {
    did: string;
    lists: string[][];
    provisional: string[];
}

// An identity's rebuilt `owned` list: the index's assets, then the DIDs of the
// other lists that are vouched for, each once, without any DID whose deletion
// waits to be anchored. When the index could not be read, the list is
// incomplete, and nothing is removed from the other lists.
export function rebuildOwned(controller: string, sources: OwnedSources): string[] {
    const revoking = new Set(sources.revoking ?? []);
    const indexed = new Set(sources.index ?? []);
    const owned = new Set<string>();

    for (const did of sources.index ?? []) {
        owned.add(did);
    }
    for (const list of sources.lists) {
        for (const did of list) {
            if (!sources.index || indexed.has(did) || vouchedFor(controller, sources.documents[did] ?? null)) {
                owned.add(did);
            }
        }
    }

    return Array.from(owned).filter(did => !revoking.has(did));
}

// Reads the controller index for `controller` page by page, handing each
// page's assets to `onPage` before the next page is read. Throws when the
// Gatekeeper lacks the route or any page fails.
export async function forEachControllerPage(
    gatekeeper: GatekeeperInterface,
    controller: string,
    onPage: (assets: string[]) => void | Promise<void>,
): Promise<void> {
    let after: string | undefined;

    for (;;) {
        const page = await gatekeeper.listControlledAssets(controller, after ? { after } : {});
        if (!page || !Array.isArray(page.assets)) {
            throw new Error('Invalid controller index page');
        }
        await onPage(page.assets);
        if (!page.next) {
            return;
        }
        if (page.next === after) {
            throw new Error('Controller index cursor did not advance');
        }
        after = page.next;
    }
}

// Every asset the controller index lists for `controller`, read page by page.
export async function readControllerIndex(gatekeeper: GatekeeperInterface, controller: string): Promise<string[]> {
    const assets: string[] = [];
    await forEachControllerPage(gatekeeper, controller, page => { assets.push(...page); });
    return assets;
}
