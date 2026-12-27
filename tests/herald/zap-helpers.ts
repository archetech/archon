import { createHash } from 'crypto';
import http from 'http';
import type { AddressInfo } from 'net';
import { bech32 } from 'bech32';
import CipherNode from '@didcid/cipher/node';
import { nostrSigner, type NostrEvent, type NostrSigner } from '../../services/herald/server/src/zaps.ts';

const cipher = new CipherNode();

export function randomSigner(): NostrSigner {
    return nostrSigner(cipher.jwkToNsec(cipher.generateRandomJwk().privateJwk));
}

export function zapRequest(sender: NostrSigner, tags: string[][], overrides: Partial<NostrEvent> = {}): NostrEvent {
    const event = sender.sign({ kind: 9734, created_at: 1_700_000_000, content: 'Zap!', tags });
    return { ...event, ...overrides };
}

function hexToWords(hex: string): number[] {
    return bech32.toWords(Buffer.from(hex, 'hex'));
}

function intToWords(value: number, length?: number): number[] {
    const words: number[] = [];
    do {
        words.unshift(value % 32);
        value = Math.floor(value / 32);
    } while (value > 0);
    while (length !== undefined && words.length < length) {
        words.unshift(0);
    }
    return words;
}

function field(type: number, data: number[]): number[] {
    return [type, ...intToWords(data.length, 2), ...data];
}

// A BOLT11 invoice with a valid bech32 checksum and a zero signature.
export function bolt11(options: { paymentHash: string; descriptionHash?: string; timestamp: number; expiry?: number }): string {
    const words = [
        ...intToWords(options.timestamp, 7),
        ...field(1, hexToWords(options.paymentHash)),
        ...(options.descriptionHash ? field(23, hexToWords(options.descriptionHash)) : []),
        ...(options.expiry !== undefined ? field(6, intToWords(options.expiry)) : []),
        ...new Array(104).fill(0),
    ];
    return bech32.encode('lnbc10u', words, 4000);
}

export function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

// A Nostr relay on a local WebSocket server that answers each EVENT with OK.
export async function fakeRelay(): Promise<{ url: string; events: { path: string; message: unknown[] }[]; close: () => Promise<void> }> {
    const events: { path: string; message: unknown[] }[] = [];
    const server = http.createServer();

    server.on('upgrade', (req, socket) => {
        const accept = createHash('sha1')
            .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
            .digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

        let buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
            buffer = Buffer.concat([buffer, chunk]);
            for (;;) {
                if (buffer.length < 2) return;
                const opcode = buffer[0] & 0x0f;
                let length = buffer[1] & 0x7f;
                let at = 2;
                if (length === 126) {
                    if (buffer.length < 4) return;
                    length = buffer.readUInt16BE(2);
                    at = 4;
                }
                if (buffer.length < at + 4 + length) return;
                const mask = buffer.subarray(at, at + 4);
                const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + length).map((byte, i) => byte ^ mask[i % 4]));
                buffer = buffer.subarray(at + 4 + length);

                if (opcode === 8) {
                    socket.end(Buffer.from([0x88, 0]));
                    return;
                }
                if (opcode === 1) {
                    const message = JSON.parse(payload.toString('utf8'));
                    events.push({ path: req.url ?? '', message });
                    const reply = Buffer.from(JSON.stringify(['OK', message[1]?.id, true, '']));
                    socket.write(Buffer.concat([Buffer.from([0x81, reply.length]), reply]));
                }
            }
        });
        socket.on('error', () => {});
    });

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;

    return {
        url: `ws://127.0.0.1:${port}`,
        events,
        close: () => new Promise<void>(resolve => {
            server.closeAllConnections?.();
            server.close(() => resolve());
        }),
    };
}
