import type { Book } from '../../../../lib/book.js';

export default async function file({ keymaster, log }: Book) {
    await keymaster.createId('Alice');

    // The bytes are stored on the node's IPFS as they are, not encrypted:
    // anyone with the CID can read them. The asset names the file.
    const did = await keymaster.createFile(Buffer.from('name,plot\nAlice,north\n'), { filename: 'plots.csv' });
    log('File', did);

    const stored = await keymaster.getFile(did);
    log('Name:', stored!.filename, 'type:', stored!.type, 'bytes:', stored!.bytes);
    log('Contents:', stored!.data!.toString());

    // A new version replaces the bytes; the DID stays the same, and the
    // earlier version is still there to read.
    await keymaster.updateFile(did, Buffer.from('name,plot\nAlice,south\n'), { filename: 'plots.csv' });
    const now = await keymaster.getFile(did);
    log('Now:', now!.data!.toString());
    const first = await keymaster.resolveAsset(did, { versionSequence: 1 }) as { file: { cid: string } };
    log('Version 1 still names the first bytes:', first.file.cid === stored!.cid && first.file.cid !== now!.cid);

    // A file meant for one identity is encrypted to it instead.
    const bob = await keymaster.createId('Bob');
    await keymaster.setCurrentId('Alice');
    const secret = await keymaster.encryptMessage('The gate code is 4321.', bob);
    await keymaster.setCurrentId('Bob');
    log('Bob decrypts:', await keymaster.decryptMessage(secret));
}
