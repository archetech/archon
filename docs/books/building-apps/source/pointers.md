# Data: a DID as a pointer, and content by CID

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

<!-- example: pointers/pointer.ts -->

The reader's wallet cannot even sign an update, since it holds no identity that controls the release (`Unknown ID`). The altered operation reaches the node and is refused: its signature does not match what it now contains, so `updateDID` returns false and nothing changes.

In Python:

<!-- example: pointers/pointer.py -->

Two things limit what goes on a DID. It is public: anyone who can reach a node that has it reads every version, so private data goes in a vault or an encrypted asset (chapter 7). And it is small: the data travels in the signed operation, which both Gatekeepers refuse when the whole operation, as compact JSON, is longer than 65,536 UTF-16 code units (a character outside the Basic Multilingual Plane, such as most emoji, counts as two). Anything larger goes on IPFS, and the DID holds its CID.

## Content by CID

Each node runs IPFS. What an app stores there is named by its CID, a content identifier derived from the bytes: the same bytes always get the same CID, and a CID always names the same bytes. So a CID suits content that never changes, such as one version of a document or one release's file, and a DID suits the one name that stays while the content changes, holding the CID of the current content.

These are methods of the node's client, `GatekeeperClient` or `DrawbridgeClient`, and the routes are public:

- `addText(text)` and `addData(buffer)` store text and bytes and return the CID (`POST /api/v1/ipfs/text`, `/api/v1/ipfs/data`). Each takes at most `ARCHON_GATEKEEPER_UPLOAD_LIMIT`, 10 MB by default. Through Drawbridge, `addData` takes at most 10 MB whatever that setting says, because Drawbridge reads the body itself before passing it on.
- `getText(cid, limit)` and `getData(cid, limit)` read them back (`GET /api/v1/ipfs/text/:cid`, `/api/v1/ipfs/data/:cid`). The node reads at most `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, or `limit` bytes where that is less; for more, it answers `413` with `{ "error": "Content too large", "limit": <bytes> }`, and the client throws. An app that reads content named by someone else, such as a CID in a user's post, gives the limit it can handle rather than reading everything and checking afterwards.
- `addDataStream(stream)` uploads a stream of any size (`POST /api/v1/ipfs/stream`), and `getDataStream(cid)` reads one back as it arrives.

The node that stores content pins it, so its IPFS keeps it. Another node can read it by CID through IPFS while a node that holds it is reachable, but keeps it only if it pins it too, so content an app relies on is stored through a node the app trusts to keep it.

Content on IPFS is as public as data on a DID: anyone who has the CID reads it. Encrypt it first if it is private (chapter 7).

<!-- example: pointers/content.ts -->

## Files, streams and downloads

A file asset is a DID whose data names a file: `{ file: { cid, filename, type, bytes } }`. `createFile(buffer, { filename })` stores the bytes and creates one, with the type found from the bytes. `createFileStream(stream, { filename, contentType, bytes })` does the same from a stream, without holding the file in memory, with the type it is given (`application/octet-stream` by default) and the size it counts if none is given; `updateFile` and `updateFileStream` point the DID at a new file. `getFile(did)` returns the file asset with its bytes read in, under the node's download limit, so a large file is read by streaming instead. Chapter 7 covers images, which add their dimensions.

`streamData(cid, { range, type, filename, method })` reads a file through `GET /api/v1/ipfs/stream/:cid` and returns the node's status, headers and the body as it arrives, unbuffered:

- **A byte range.** `range: 'bytes=0-15'` (or `bytes=100-`, or `bytes=-100` for the last hundred) answers `206` with `Content-Range: bytes 0-15/<size>` and only those bytes, which is how a player seeks in a recording or a reader opens one page of a PDF. A range that starts at or past the end answers `416` with `Content-Range: bytes */<size>`. A malformed range, or several, is ignored and the whole file is sent. `method: 'HEAD'` returns the headers alone, with the size in `Content-Length`.
- **A type.** The node sends a stored file with the `Content-Type` that `type` asks for only when it is one of a fixed list: `application/octet-stream`, `application/pdf`, `application/json`, `text/plain`, the common image types (PNG, JPEG, GIF, WebP and AVIF) and the common audio and video types. Anything else, such as `text/html`, `image/svg+xml` or `text/csv`, is sent as `application/octet-stream`. Anyone can store bytes on a node, so this keeps a stored file from acting as a page of the node's site. Every answer also has `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox; default-src 'none'`.
- **A download.** `filename` adds a `Content-Disposition: attachment` header with that file name, so a browser that follows the link saves the file under that name. A link to `<node>/api/v1/ipfs/stream/<cid>?filename=<name>` does the same from a page.

An app can link to the stream route directly, since it is public, or pass a read on through its own server; Drawbridge passes the range, the status and the headers on unchanged.

<!-- example: pointers/files.ts -->
