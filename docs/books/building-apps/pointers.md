# 4. Data: a DID as a pointer, and content by CID

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you can keep any data under a DID that never changes, update it so that every reader can check who wrote each version, read any version back, store text, bytes and files on a node by CID, read them whole, with a limit or a byte range at a time, and offer a file as a download.

**It needs** chapter 3: creating an identity and resolving a DID. The examples are given a Keymaster with a new wallet, and the node.

**Examples:** `pointer.ts`, `content.ts` and `files.ts`, all in `examples/pointers/`, run in-process. `pointer.py` is `pointer.ts` in Python, run against a node.

## A DID as a pointer

An identity is one kind of DID. An *asset* is the other: a DID with no keys of its own, controlled by an identity, that holds whatever JSON its controller gives it. That makes a DID a pointer an app can use for any data:

- **It never changes.** The DID is fixed when the asset is created. Whatever refers to it (a link, a QR code, another DID's data) keeps working through every change to the data.
- **Only its controller can change it.** Each change is an update signed with the controller's key, and a node accepts an update only with a valid signature over exactly what the update contains. A reader does not have to trust whoever passed the data on: the node checks each signature against the controller's key at the time, and a reader can ask it to check them again (`resolveDID(did, { verify: true })`).
- **Every version is kept.** A change is a new version. A reader asks for the latest, or for an earlier one by number, by time or by version ID, as chapter 3 describes.
- **Anyone with the DID can read it**, from any node that has it. On `hyperswarm`, nodes pass its operations to their peers as they arrive, best effort, so a node can miss one or learn it later from a peer that kept it. On a chain registry, the operations are also anchored in a block, which every node that follows that chain reads. On `local`, only the node that created it has it (chapter 3, "Creating an identity").

`createAsset(data, { registry, controller, alias })` creates one, controlled by the current identity or by the identity `controller` names, and returns its DID. `data` is any JSON value that JavaScript does not read as false (so not `""`, `0`, `false` or `null`), usually an object. `mergeData(did, data)` changes the members of an object it names and keeps the others, and `updateDID(did, { didDocumentData })` replaces the data whole. `resolveAsset(did, options)` returns just the data, or `{}` for a DID that was deleted; `resolveDID` returns the whole document, with the version in its metadata.

`transferAsset(did, identity)` gives the asset to another controller, who signs its updates from then on. `revokeDID(did)` deletes it: it resolves as deactivated and takes no more updates. An asset created with `validUntil` is removed by the node's garbage collection after that time, which suits data that should not outlive its use, such as a challenge.

```ts
import type { Book } from '../../../../lib/book.js';

// A publisher keeps one DID that names its app's latest release. The DID
// never changes; each release is a new version of it, signed by the
// publisher, and anyone who has the DID reads it from any node that has it.
export default async function pointer({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Publisher');

    // An asset holds whatever JSON its controller gives it.
    const release = await keymaster.createAsset({ version: '1.0.0', notes: 'First release.' }, { alias: 'release' });

    // Each change is an update that the controller signs. mergeData changes
    // the members it names and keeps the others.
    await keymaster.mergeData('release', { version: '1.1.0', notes: 'Faster sync.' });
    const second = await keymaster.resolveDID(release);
    const between = new Date().toISOString();
    await new Promise(resolve => setTimeout(resolve, 10));
    await keymaster.mergeData('release', { version: '1.2.0', notes: 'Offline mode.' });

    // A reader needs only the DID and a node. It reads the latest version,
    // or any earlier one.
    const reader = await newKeymaster();
    const latest = await reader.resolveDID(release);
    log('Latest:', latest.didDocumentData, 'version', latest.didDocumentMetadata?.versionSequence, 'confirmed:', latest.didDocumentMetadata?.confirmed);
    log('First:', (await reader.resolveDID(release, { versionSequence: 1 })).didDocumentData);
    log('Before the third:', (await reader.resolveDID(release, { versionTime: between })).didDocumentData);
    log('By its version ID:', (await reader.resolveDID(release, { versionId: second.didDocumentMetadata?.versionId })).didDocumentData);

    // The whole history, oldest first, as the node resolves each version.
    const [history] = await gatekeeper.resolveVersions([release]);
    log('History:', history.map(version => (version.didDocumentData as { version: string }).version));

    // Only the controller can sign an update. The reader's wallet holds no
    // identity that controls the release, so it cannot sign one.
    try {
        await reader.mergeData(release, { version: '9.9.9' });
    } catch (error) {
        log('The reader changes it:', (error as Error).message);
    }

    // And a node accepts an update only with a valid signature of the
    // controller over exactly what it contains. Here the publisher's last
    // update is altered after it was signed, to follow the latest version
    // with other data, and refused.
    const [events] = await gatekeeper.exportDIDs([release]);
    const signed = events.at(-1)!.operation;
    const altered = { ...signed, previd: latest.didDocumentMetadata?.versionId, doc: { didDocumentData: { version: '9.9.9', notes: 'Not from the publisher.' } } };
    try {
        log('An altered update accepted:', await gatekeeper.updateDID(altered));
    } catch (error) {
        log('An altered update:', (error as Error).message);
    }
    log('Still:', (await reader.resolveDID(release)).didDocumentData);
}
```

*`pointers/pointer.ts`*

Output:

```text
Latest: {
  "version": "1.2.0",
  "notes": "Offline mode."
} version 3 confirmed: true
First: {
  "version": "1.0.0",
  "notes": "First release."
}
Before the third: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
By its version ID: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
History: [
  "1.0.0",
  "1.1.0",
  "1.2.0"
]
The reader changes it: Unknown ID
An altered update accepted: false
Still: {
  "version": "1.2.0",
  "notes": "Offline mode."
}
```

The reader's wallet cannot even sign an update, since it holds no identity that controls the release (`Unknown ID`). The altered operation reaches the node and is refused: its signature does not match what it now contains, so `updateDID` returns false and nothing changes.

In Python:

```py
"""A publisher keeps one DID that names its app's latest release, as
pointer.ts does."""
import asyncio
from datetime import datetime, timezone

from book import Book, run


async def pointer(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    await keymaster.create_id("Publisher")

    # An asset holds whatever JSON its controller gives it.
    release = await keymaster.create_asset({"version": "1.0.0", "notes": "First release."}, {"alias": "release"})

    # Each change is an update that the controller signs.
    await keymaster.merge_data("release", {"version": "1.1.0", "notes": "Faster sync."})
    second = await keymaster.resolve_did(release)
    between = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    await asyncio.sleep(0.01)
    await keymaster.merge_data("release", {"version": "1.2.0", "notes": "Offline mode."})

    # A reader needs only the DID and a node.
    reader = await book.new_keymaster()
    latest = await reader.resolve_did(release)
    log("Latest:", latest["didDocumentData"], "version", latest["didDocumentMetadata"]["versionSequence"])
    log("First:", (await reader.resolve_did(release, {"versionSequence": 1}))["didDocumentData"])
    log("Before the third:", (await reader.resolve_did(release, {"versionTime": between}))["didDocumentData"])
    log("By its version ID:", (await reader.resolve_did(release, {"versionId": second["didDocumentMetadata"]["versionId"]}))["didDocumentData"])

    # Only the controller can sign an update.
    try:
        await reader.merge_data(release, {"version": "9.9.9"})
    except Exception as error:
        log("The reader changes it:", str(error))
    log("Still:", (await reader.resolve_did(release))["didDocumentData"])


run(pointer)
```

*`pointers/pointer.py`*

Output:

```text
Latest: {
  "version": "1.2.0",
  "notes": "Offline mode."
} version 3
First: {
  "version": "1.0.0",
  "notes": "First release."
}
Before the third: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
By its version ID: {
  "version": "1.1.0",
  "notes": "Faster sync."
}
The reader changes it: Unknown ID
Still: {
  "version": "1.2.0",
  "notes": "Offline mode."
}
```

Two things limit what goes on a DID. It is public: anyone who can reach a node that has it reads every version, so private data goes in a vault or an encrypted asset (chapter 7). And it is small: the data travels in the signed operation, which both Gatekeepers refuse when the whole operation, as compact JSON, is longer than 65,536 UTF-16 code units (a character outside the Basic Multilingual Plane, such as most emoji, counts as two). Anything larger goes on IPFS, and the DID holds its CID.

## Content by CID

Each node runs IPFS. What an app stores there is named by its CID, a content identifier derived from the bytes: the same bytes always get the same CID, and a CID always names the same bytes. So a CID suits content that never changes, such as one version of a document or one release's file, and a DID suits the one name that stays while the content changes, holding the CID of the current content.

These are methods of the node's client, `GatekeeperClient` or `DrawbridgeClient`, and the routes are public:

- `addText(text)` and `addData(buffer)` store text and bytes and return the CID (`POST /api/v1/ipfs/text`, `/api/v1/ipfs/data`). Each takes at most `ARCHON_GATEKEEPER_UPLOAD_LIMIT`, 10 MB by default. Through Drawbridge, `addData` takes at most 10 MB whatever that setting says, because Drawbridge reads the body itself before passing it on.
- `getText(cid, limit)` and `getData(cid, limit)` read them back (`GET /api/v1/ipfs/text/:cid`, `/api/v1/ipfs/data/:cid`). The node reads at most `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, or `limit` bytes where that is less; for more, it answers `413` with `{ "error": "Content too large", "limit": <bytes> }`, and the client throws. An app that reads content named by someone else, such as a CID in a user's post, gives the limit it can handle rather than reading everything and checking afterwards.
- `addDataStream(stream)` uploads a stream of any size (`POST /api/v1/ipfs/stream`), and `getDataStream(cid)` reads one back as it arrives.

The node that stores content pins it, so its IPFS keeps it. Another node can read it by CID through IPFS while a node that holds it is reachable, but keeps it only if it pins it too, so content an app relies on is stored through a node the app trusts to keep it.

Content on IPFS is as public as data on a DID: anyone who has the CID reads it. Encrypt it first if it is private (chapter 7).

```ts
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
```

*`pointers/content.ts`*

Output:

```text
Text: "# Release notes\n\nOffline mode.\n"
The same text again has the same CID: true
Bytes: 89504e470d0a1a0a
Read with a limit of 10 bytes: Content too large: more than 10 bytes
Now: "# Release notes\n\nOffline mode, and faster sync.\n"
Version 1: "# Release notes\n\nOffline mode.\n"
```

## Files, streams and downloads

A file asset is a DID whose data names a file: `{ file: { cid, filename, type, bytes } }`. `createFile(buffer, { filename })` stores the bytes and creates one, with the type found from the bytes. `createFileStream(stream, { filename, contentType, bytes })` does the same from a stream, without holding the file in memory, with the type it is given (`application/octet-stream` by default) and the size it counts if none is given; `updateFile` and `updateFileStream` point the DID at a new file. `getFile(did)` returns the file asset with its bytes read in, under the node's download limit, so a large file is read by streaming instead. Chapter 7 covers images, which add their dimensions.

`streamData(cid, { range, type, filename, method })` reads a file through `GET /api/v1/ipfs/stream/:cid` and returns the node's status, headers and the body as it arrives, unbuffered:

- **A byte range.** `range: 'bytes=0-15'` (or `bytes=100-`, or `bytes=-100` for the last hundred) answers `206` with `Content-Range: bytes 0-15/<size>` and only those bytes, which is how a player seeks in a recording or a reader opens one page of a PDF. A range that starts at or past the end answers `416` with `Content-Range: bytes */<size>`. A malformed range, or several, is ignored and the whole file is sent. `method: 'HEAD'` returns the headers alone, with the size in `Content-Length`.
- **A type.** The node sends a stored file with the `Content-Type` that `type` asks for only when it is one of a fixed list: `application/octet-stream`, `application/pdf`, `application/json`, `text/plain`, the common image types (PNG, JPEG, GIF, WebP and AVIF) and the common audio and video types. Anything else, such as `text/html`, `image/svg+xml` or `text/csv`, is sent as `application/octet-stream`. Anyone can store bytes on a node, so this keeps a stored file from acting as a page of the node's site. Every answer also has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`.
- **A download.** `filename` adds a `Content-Disposition: attachment` header with that file name, so a browser that follows the link saves the file under that name. A link to `<node>/api/v1/ipfs/stream/<cid>?filename=<name>` does the same from a page.

An app can link to the stream route directly, since it is public, or pass a read on through its own server; Drawbridge passes the range, the status and the headers on unchanged.

```ts
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Readable } from 'node:stream';
import GatekeeperClient from '@didcid/clients/gatekeeper';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type Gatekeeper from '@didcid/gatekeeper';
import { createGatekeeperApp } from '../../../../../../services/gatekeeper/server/src/gatekeeper-api.ts';
import config from '../../../../../../services/gatekeeper/server/src/config.js';
import type { Book } from '../../../../lib/book.js';

// A file asset is a DID that names a file stored by CID, with its name, type
// and size. The file is uploaded as a stream, and read back whole or a byte
// range at a time through the node's stream route.
export default async function files({ keymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Publisher');

    // 1,000 rows of a dataset, made one at a time and uploaded as a stream:
    // createFileStream does not hold the whole file in memory.
    async function* rows() {
        for (let i = 0; i < 1000; i++) {
            yield Buffer.from(`${i},${(i * 7) % 100}\n`);
        }
    }
    const dataset = await keymaster.createFileStream(Readable.from(rows()), {
        filename: 'readings.csv',
        contentType: 'text/csv',
    });
    const { filename, type, bytes, cid } = (await keymaster.resolveAsset(dataset) as { file: { filename: string, type: string, bytes: number, cid: string } }).file;
    log('The file asset:', { filename, type, bytes });

    // An app reads the node's routes over HTTP. Here the example serves its
    // in-process node's API itself.
    const node = await serve(gatekeeper);
    try {
        const client = await GatekeeperClient.create({ url: node.url, waitUntilReady: false });

        // A byte range: 206, the range in Content-Range, and only those bytes.
        const part = await client.streamData(cid, { range: 'bytes=0-15' });
        log('Range 0-15:', part.status, part.headers['content-range'], JSON.stringify(await read(part.body)));

        // A range that starts past the end: 416, with the size.
        const past = await client.streamData(cid, { range: `bytes=${bytes}-` });
        log('Past the end:', past.status, past.headers['content-range']);

        // The whole file as a download. The node sends a stored file only as
        // one of a few safe types; text/csv is not one of them, so it is sent
        // as bytes, and the browser saves it under the file name.
        const download = await client.streamData(cid, { type, filename });
        // The file name, whether or not the header quotes it.
        const saveAs = /filename="?([^";]+)"?/.exec(String(download.headers['content-disposition']))?.[1];
        log('Download:', download.status, download.headers['content-type'], 'save as', saveAs, (await read(download.body)).length, 'bytes');
    }
    finally {
        await node.close();
    }
}

async function read(body: AsyncIterable<Uint8Array>): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString();
}

async function serve(gatekeeper: GatekeeperInterface): Promise<{ url: string, close(): Promise<void> }> {
    const { app } = createGatekeeperApp({
        gatekeeper: gatekeeper as Gatekeeper,
        config: { ...config, adminApiKey: '', fallbackURL: '', confirmFallbackURL: '' },
        ready: true,
        httpLogging: false,
    });
    const server = await new Promise<Server>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        close: () => new Promise<void>(resolve => server.close(() => resolve())),
    };
}
```

*`pointers/files.ts`*

Output:

```text
The file asset: {
  "filename": "readings.csv",
  "type": "text/csv",
  "bytes": 6790
}
Range 0-15: 206 bytes 0-15/6790 "0,0\n1,7\n2,14\n3,2"
Past the end: 416 bytes */6790
Download: 200 application/octet-stream save as readings.csv 6790 bytes
```

*Memeplex edition (v0.17.0): [did:cid:bagaaierarzcxkl3na66sssr33357rpmz4utmfg7kdt6b7pq3c5meah3mo7ka](https://4tress.org/memepool/p/did:cid:bagaaierarzcxkl3na66sssr33357rpmz4utmfg7kdt6b7pq3c5meah3mo7ka)*
