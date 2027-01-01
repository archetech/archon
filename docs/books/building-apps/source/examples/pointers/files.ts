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
