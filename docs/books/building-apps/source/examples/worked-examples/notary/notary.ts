import { createHash } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

// The chain whose blocks give the time. A version's upper bound is the block
// that anchored it, so the stamp must be created on a chain registry.
const REGISTRY = 'BTC:mainnet';

function sha256(document: Buffer): string {
    return createHash('sha256').update(document).digest('hex');
}

// Stamps a document: creates an asset holding its hash on the chain. The
// document itself stays with the user; only its hash is public.
export async function stamp(keymaster: Keymaster, document: Buffer): Promise<string> {
    return keymaster.createAsset({ notarized: { sha256: sha256(document) } }, { registry: REGISTRY });
}

export interface Block {
    height: number;
    time: string;
}

export interface Existed {
    // The block that anchored the stamp: the document existed by then.
    by: Block;
    // The latest block the stamp's creator said they had seen, if any. This
    // is the creator's choice, so it shows only that the stamp was made after
    // that block at the earliest, and says nothing about the document.
    after?: Block;
}

// Checks a document against a stamp, from the stamp's DID alone, on the
// checker's own node.
// It reads the stamp's first version, the creation, so a later change to the
// asset cannot change the time it reports.
export async function check(gatekeeper: GatekeeperInterface, did: string, document: Buffer): Promise<Existed | null> {
    // `verify` checks the creation's signature again instead of relying on what
    // the node stored.
    const first = await gatekeeper.resolveDID(did, { versionSequence: 1, verify: true });
    const data = first.didDocumentData as { notarized?: { sha256?: unknown } } | undefined;

    if (first.didDocumentRegistration?.type !== 'asset' || first.didDocumentRegistration?.registry !== REGISTRY || data?.notarized?.sha256 !== sha256(document)) {
        return null;
    }

    // A creation counts as confirmed from the start, so `confirmed` does not
    // say it is anchored. Only the upper bound does.
    const { upperBound, lowerBound } = first.didDocumentMetadata?.timestamp ?? {};
    if (!upperBound) {
        return null;
    }

    return {
        by: { height: upperBound.height, time: upperBound.timeISO },
        after: lowerBound && { height: lowerBound.height, time: lowerBound.timeISO },
    };
}

// Prints which blocks a check reports.
const blocks = (existed: Existed | null) => existed && { by: existed.by.height, after: existed.after?.height };

export default async function notary({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Alice');
    const contract = Buffer.from('Alice agrees to deliver 40 jars of honey by June.');

    // Alice stamps her document. Until a block anchors the stamp, it proves
    // nothing about time.
    const did = await stamp(keymaster, contract);
    log('Before anchoring:', blocks(await check(gatekeeper, did, contract)));

    // On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper, REGISTRY);
    log('After anchoring:', blocks(await check(gatekeeper, did, contract)));

    // Any other document fails, even one differing by a character.
    log('Another document:', blocks(await check(gatekeeper, did, Buffer.from('Alice agrees to deliver 400 jars of honey by June.'))));

    // Alice changes the asset later, and that change is anchored in a later
    // block. The stamp's first version, and the time it reports, stay as
    // they were.
    await keymaster.mergeData(did, { notarized: { sha256: sha256(Buffer.from('a different document')) } });
    await anchor(gatekeeper, REGISTRY);
    const latest = await gatekeeper.resolveDID(did);
    log('Latest version:', latest.didDocumentMetadata?.versionSequence, 'anchored in block', latest.didDocumentMetadata?.timestamp?.upperBound?.height);
    log('Checked again:', blocks(await check(gatekeeper, did, contract)));

    // Anyone with a copy of the document can stamp it too, so a stamp shows
    // that the document's hash existed by its block, not who wrote it, and not
    // that it did not exist earlier.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const copy = await stamp(bobsWallet, contract);
    await anchor(gatekeeper, REGISTRY);
    const bobs = await check(gatekeeper, copy, contract);
    // Bob's stamp was made after block 2, the latest his Keymaster knew of,
    // so it has a lower bound too.
    log('Bob\'s stamp:', blocks(bobs));
    log('Signed by Bob:', (await gatekeeper.resolveDID(copy)).didDocument?.controller === (await bobsWallet.fetchIdInfo()).did);
}
