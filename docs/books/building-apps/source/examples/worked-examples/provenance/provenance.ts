import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';

// One step in an item's life, as the holder at that step wrote it.
export interface Record {
    step: string;
    note?: string;
}

interface Item {
    provenance?: { item?: unknown; records?: unknown };
}

// The maker creates the item: an asset holding its description and the first
// record. The maker is its controller.
export async function make(keymaster: Keymaster, item: string, note: string): Promise<string> {
    return keymaster.createAsset({ provenance: { item, records: [{ step: 'made', note }] } });
}

// The current holder adds a record. An update replaces the asset's data as a
// whole component, and mergeData replaces each top-level member it is given,
// so the holder reads the list and writes it back with the new record added.
export async function record(keymaster: Keymaster, did: string, entry: Record): Promise<void> {
    const data = (await keymaster.resolveDID(did)).didDocumentData as Item | undefined;
    const records = Array.isArray(data?.provenance?.records) ? data.provenance.records : [];
    await keymaster.mergeData(did, { provenance: { ...data?.provenance, records: [...records, entry] } });
}

// What one version of the item says, and who wrote it.
export interface Step {
    version: number;
    // The DID whose key signed this version. A creation is signed by the
    // controller it names; every later version must be signed by the
    // controller of the version before it.
    writtenBy: string;
    // The controller after this version: a transfer changes it.
    heldBy: string;
    // The records this version added after those already there.
    added?: Record[];
    // Whether this version changed or removed records written before it.
    rewritten?: boolean;
}

// Reads an item's whole history from its DID alone, on the checker's own node.
export async function history(gatekeeper: GatekeeperInterface, did: string): Promise<Step[] | null> {
    // `verify` checks every operation's signature again, up to the latest
    // version, instead of relying on what the node stored.
    const latest = await gatekeeper.resolveDID(did, { verify: true });
    if (latest.didDocumentRegistration?.type !== 'asset') {
        return null;
    }

    const [versions] = await gatekeeper.resolveVersions([did]);
    const steps: Step[] = [];
    let before: Record[] = [];
    let previous: string | undefined;

    for (const version of versions) {
        const heldBy = version.didDocument?.controller;
        if (!heldBy) {
            return null;
        }
        const records = (version.didDocumentData as Item | undefined)?.provenance?.records;
        const list = Array.isArray(records) ? records as Record[] : [];
        // The records before this version must still be there, unchanged and
        // in order, for what follows them to count as added.
        const kept = before.length <= list.length && before.every((entry, i) => JSON.stringify(entry) === JSON.stringify(list[i]));
        const added = kept ? list.slice(before.length) : [];
        steps.push({
            version: Number(version.didDocumentMetadata?.versionSequence),
            writtenBy: previous ?? heldBy,
            heldBy,
            ...(added.length > 0 && { added }),
            ...(!kept && { rewritten: true }),
        });
        before = list;
        previous = heldBy;
    }

    return steps;
}

export default async function provenance({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    const maker = keymaster;
    const makerDid = await maker.createId('Maker');
    const shipper = await newKeymaster();
    const shipperDid = await shipper.createId('Shipper');
    const seller = await newKeymaster();
    const sellerDid = await seller.createId('Seller');
    const buyer = await newKeymaster();
    const buyerDid = await buyer.createId('Buyer');
    const names = new Map([[makerDid, 'Maker'], [shipperDid, 'Shipper'], [sellerDid, 'Seller'], [buyerDid, 'Buyer']]);

    // The maker makes a jar of honey and hands it to the shipper.
    const jar = await make(maker, 'Jar of honey, batch 17', 'Harvested in June');
    await maker.transferAsset(jar, shipperDid);

    // The shipper records the journey and hands it to the seller. A record is
    // only what its writer says: "kept cold" is signed, not proved.
    await record(shipper, jar, { step: 'shipped', note: 'Kept cold' });
    await shipper.transferAsset(jar, sellerDid);
    await record(seller, jar, { step: 'received' });

    // Before buying, the buyer reads the history and sees who wrote each step.
    const show = (steps: Step[] | null) => steps?.map(step => ({
        version: step.version,
        writtenBy: names.get(step.writtenBy),
        heldBy: names.get(step.heldBy),
        ...(step.added && { added: step.added.map(entry => entry.step) }),
        ...(step.rewritten && { rewritten: true }),
    }));
    log('History:', show(await history(gatekeeper, jar)));

    // A holder can rewrite the records before theirs, since each version
    // replaces the whole list, but the history shows which version did.
    await seller.mergeData(jar, { provenance: { item: 'Jar of honey, batch 17', records: [{ step: 'made', note: 'Harvested in June' }, { step: 'received' }] } });
    log('After the seller drops the shipper\'s record:', show(await history(gatekeeper, jar))?.at(-1));

    // The seller sells it: the buyer holds it now, and can add records or
    // hand it on in turn. Nobody can add a step under someone else's name.
    await seller.transferAsset(jar, buyerDid);
    log('Held by:', names.get((await gatekeeper.resolveDID(jar)).didDocument?.controller ?? ''));
    try {
        await record(seller, jar, { step: 'recalled' });
    } catch (error) {
        log('The seller adds a record after selling it:', (error as Error).message);
    }
}
