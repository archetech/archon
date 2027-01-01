import type { Book } from '../../../../lib/book.js';

// Content stored on the node's IPFS is named by its CID, which is derived
// from the bytes: the same bytes always have the same CID, and a CID always
// names the same bytes. A DID gives changing content one name that stays.
export default async function content({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // Text and bytes, stored and read back by CID.
    const text = await gatekeeper.addText('# Release notes\n\nOffline mode.\n');
    log('Text:', JSON.stringify(await gatekeeper.getText(text)));
    log('The same text again has the same CID:', await gatekeeper.addText('# Release notes\n\nOffline mode.\n') === text);

    const bytes = await gatekeeper.addData(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    log('Bytes:', (await gatekeeper.getData(bytes))?.toString('hex'));

    // A reader that takes no more than it can handle says so: content larger
    // than the limit is refused, not cut short.
    try {
        await gatekeeper.getText(text, 10);
    } catch (error) {
        log('Read with a limit of 10 bytes:', (error as Error).message);
    }

    // A document whose text changes: the DID holds the document's title and
    // the CID of its current text, and an edit stores the new text and
    // points the DID at it.
    await keymaster.createId('Author');
    const doc = await keymaster.createAsset({ title: 'Release notes', content: text });
    const edited = await gatekeeper.addText('# Release notes\n\nOffline mode, and faster sync.\n');
    await keymaster.mergeData(doc, { content: edited });

    // A reader resolves the DID, then reads the text it names. An earlier
    // version of the DID still names the earlier text.
    const reader = await newKeymaster();
    const now = await reader.resolveAsset(doc) as { title: string, content: string };
    const then = await reader.resolveAsset(doc, { versionSequence: 1 }) as { content: string };
    log('Now:', JSON.stringify(await gatekeeper.getText(now.content)));
    log('Version 1:', JSON.stringify(await gatekeeper.getText(then.content)));
}
