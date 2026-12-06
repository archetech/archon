export interface JSONEncodingOptions {
    canonical?: boolean;
}

// A part of a stored file: `length` bytes from `offset`, or every byte from
// `offset` when no length is given.
export interface DataRange {
    offset: number;
    length?: number;
}

export interface IPFSClient {
    addText(text: string): Promise<string>;
    // `limit` is the most bytes that are read. What a CID names may be any
    // size, and is whatever whoever made it chose: a read that passes the
    // limit stops and throws ContentTooLargeError, with no more held than that.
    getText(cid: string, limit?: number): Promise<string>;
    addData(data: Buffer): Promise<string>;
    getData(cid: string, limit?: number): Promise<Buffer>;
    addDataStream(stream: AsyncIterable<Uint8Array>): Promise<string>;
    // Reads the whole file, or only the bytes `range` names.
    getDataStream(cid: string, range?: DataRange): AsyncIterable<Uint8Array>;
    // The size in bytes of the file a CID names, without reading it. Throws
    // when the CID does not name a file, or the node cannot find it.
    getDataSize(cid: string): Promise<number>;
    addJSON(json: any, options?: JSONEncodingOptions): Promise<string>;
    getJSON(cid: string): Promise<any>;
}
