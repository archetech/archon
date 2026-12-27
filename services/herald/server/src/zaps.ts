// Nostr zaps (NIP-57) to a Herald Lightning address. Herald validates the zap
// request a sender's client passes to the LNURL callback, asks the name's
// Lightning endpoint for an invoice that commits to it, watches the node's
// Lightning mediator for its payment, and then signs a zap receipt (kind 9735)
// with a key of its own and sends it to the relays the zap request names.
//
// Pending zaps are kept in memory only. After a restart Herald no longer knows
// about the invoices it handed out, so the payments still arrive but no receipt
// is published for them. A zap is watched for at most ZAP_WATCH_MS after its
// invoice is issued, so a zap paid later than that gets no receipt either.
import { createHash } from 'crypto';
import CipherNode from '@didcid/cipher/node';
import type Keymaster from '@didcid/keymaster';
import type KeymasterClient from '@didcid/clients/keymaster';
import { relayTargets } from './relays.js';

const cipher = new CipherNode();

// The most UTF-8 bytes of a description the Lightning mediator commits an
// invoice to.
export const ZAP_DESCRIPTION_LIMIT = 4096;
// The most zaps waiting for payment, or for their receipt to be delivered, at
// once. Anyone can ask the callback for a zap invoice, so the bound is what
// keeps memory in check; ZAP_WATCH_MS keeps one caller from holding it long.
export const MAX_PENDING_ZAPS = 5000;
// How often the mediator is asked whether pending zaps are paid.
export const ZAP_POLL_MS = 3000;
// A pending zap is dropped at its invoice's expiry or this long after the
// invoice was issued, whichever is sooner. A zap is paid within seconds of its
// invoice.
export const ZAP_WATCH_MS = 10 * 60 * 1000;
// When a receipt could not be sent to some of its relays, it is sent to them
// again after each of these delays, and then given up.
export const RECEIPT_RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];
// How long a request to the mediator may take.
const MEDIATOR_TIMEOUT_MS = 10_000;
// Requests to the mediator in flight at once during a poll.
const POLL_CONCURRENCY = 16;

const HEX64 = /^[0-9a-f]{64}$/;
const HEX128 = /^[0-9a-f]{128}$/;

export interface NostrEvent {
    id: string;
    pubkey: string;
    created_at: number;
    kind: number;
    tags: string[][];
    content: string;
    sig: string;
}

export type NostrTemplate = Pick<NostrEvent, 'created_at' | 'kind' | 'tags' | 'content'>;

export interface NostrSigner {
    pubkey: string;
    sign(template: NostrTemplate): NostrEvent;
}

export function isNostrPubkey(value: unknown): value is string {
    return typeof value === 'string' && HEX64.test(value);
}

// NIP-01: the event ID is the SHA-256 of the serialized event.
export function nostrEventId(event: Omit<NostrEvent, 'id' | 'sig'>): string {
    return cipher.hashMessage(JSON.stringify([0, event.pubkey, event.created_at, event.kind, event.tags, event.content]));
}

// Signs events locally with the key of an nsec.
export function nostrSigner(nsec: string): NostrSigner {
    const keypair = cipher.nsecToJwk(nsec);
    const { pubkey } = cipher.jwkToNostr(keypair.publicJwk);
    return {
        pubkey,
        sign(template: NostrTemplate): NostrEvent {
            const unsigned = { ...template, pubkey };
            const id = nostrEventId(unsigned);
            return { ...unsigned, id, sig: cipher.signSchnorr(id, keypair.privateJwk) };
        },
    };
}

// Herald's Nostr key is the key of its service identity. The identity is given
// one when it publishes none; a key it already publishes is kept, because
// Keymaster's addNostr replaces it. Returns the nsec Herald signs receipts with.
export async function heraldNostrKey(keymaster: Keymaster | KeymasterClient, name: string): Promise<string> {
    const doc: any = await keymaster.resolveDID(name);
    const published = doc?.didDocumentData?.nostr?.pubkey;

    if (!isNostrPubkey(published)) {
        await keymaster.addNostr(name);
        console.log(`Added a Nostr key to ${name} for zap receipts`);
    }

    const nsec = await keymaster.exportNsec(name);

    if (isNostrPubkey(published)) {
        const { pubkey } = cipher.jwkToNostr(cipher.nsecToJwk(nsec).publicJwk);
        if (pubkey !== published) {
            console.warn(`Warning: ${name} publishes Nostr key ${published}, but its wallet holds ${pubkey}; zap receipts are signed with the wallet's key`);
        }
    }

    return nsec;
}

function isTag(tag: unknown): tag is string[] {
    return Array.isArray(tag) && tag.length > 0 && tag.every(item => typeof item === 'string');
}

// A NIP-01 event with a valid ID and signature, or null.
export function readNostrEvent(value: unknown): NostrEvent | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return null;
    }

    const event = value as Record<string, unknown>;

    if (!isNostrPubkey(event.pubkey)
        || typeof event.id !== 'string' || !HEX64.test(event.id)
        || typeof event.sig !== 'string' || !HEX128.test(event.sig)
        || !Number.isSafeInteger(event.created_at) || (event.created_at as number) < 0
        || !Number.isSafeInteger(event.kind) || (event.kind as number) < 0
        || typeof event.content !== 'string'
        || !Array.isArray(event.tags) || !event.tags.every(isTag)) {
        return null;
    }

    const candidate = event as unknown as NostrEvent;

    if (nostrEventId(candidate) !== candidate.id) {
        return null;
    }

    if (!cipher.verifySchnorr(candidate.id, candidate.sig, candidate.pubkey)) {
        return null;
    }

    return candidate;
}

// NIP-01 event coordinate: <kind>:<pubkey>:<d tag>.
function isEventCoordinate(value: string | undefined): boolean {
    return typeof value === 'string' && /^\d+:[0-9a-f]{64}:/.test(value);
}

export interface ZapRequest {
    event: NostrEvent;
    relays: string[];
}

export interface ZapRequestContext {
    // The recipient's Nostr key, as the name's DID publishes it.
    recipient: string;
    // The callback's amount parameter, in millisatoshis.
    amount: number;
    // Herald's key, which signs the receipt.
    receiptPubkey: string;
}

// Validates a zap request as NIP-57 Appendix D asks, and as this server needs.
// Returns the reason it is refused, or the request.
export function readZapRequest(raw: string, context: ZapRequestContext): ZapRequest | string {
    if (Buffer.byteLength(raw, 'utf8') > ZAP_DESCRIPTION_LIMIT) {
        return `Zap request must be at most ${ZAP_DESCRIPTION_LIMIT} bytes`;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        return 'Zap request is not JSON';
    }

    const event = readNostrEvent(parsed);
    if (!event) {
        return 'Zap request is not a validly signed Nostr event';
    }

    if (event.kind !== 9734) {
        return 'Zap request must be of kind 9734';
    }

    if (event.tags.length === 0) {
        return 'Zap request has no tags';
    }

    const named = (name: string) => event.tags.filter(tag => tag[0] === name);

    const p = named('p');
    if (p.length !== 1) {
        return 'Zap request must have exactly one p tag';
    }
    if (p[0][1] !== context.recipient) {
        return 'Zap request p tag is not the recipient\'s key';
    }

    if (named('e').length > 1) {
        return 'Zap request must have at most one e tag';
    }

    const a = named('a');
    if (a.length > 1) {
        return 'Zap request must have at most one a tag';
    }
    if (a.length === 1 && !isEventCoordinate(a[0][1])) {
        return 'Zap request a tag is not an event coordinate';
    }

    const P = named('P');
    if (P.length > 1) {
        return 'Zap request must have at most one P tag';
    }
    if (P.length === 1 && P[0][1] !== context.receiptPubkey) {
        return 'Zap request P tag is not the zap receipt\'s key';
    }

    const amount = named('amount');
    if (amount.length > 1) {
        return 'Zap request must have at most one amount tag';
    }
    if (amount.length === 1 && amount[0][1] !== String(context.amount)) {
        return 'Zap request amount does not match the amount parameter';
    }

    const relaysTag = named('relays')[0];
    if (!relaysTag) {
        return 'Zap request has no relays tag';
    }
    const relays = relayTargets(relaysTag.slice(1));
    if (relays.length === 0) {
        return 'Zap request names no relay a receipt can be sent to';
    }

    return { event, relays };
}

export interface Bolt11Fields {
    timestamp: number;
    expiry: number;
    paymentHash?: string;
    descriptionHash?: string;
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';

function wordsToHex(words: number[]): string {
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (const word of words) {
        value = (value << 5) | word;
        bits += 5;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((value >> bits) & 0xff);
        }
    }
    return Buffer.from(bytes).toString('hex');
}

// The timestamp, expiry, payment hash and description hash of a BOLT11
// invoice. The invoice comes from the name's Lightning service, so the
// checksum and signature are not checked here; the payer's wallet checks them.
export function readBolt11(invoice: string): Bolt11Fields | null {
    const text = invoice.toLowerCase();
    const separator = text.lastIndexOf('1');
    if (!text.startsWith('ln') || separator < 0) {
        return null;
    }

    const words: number[] = [];
    for (const char of text.slice(separator + 1)) {
        const word = BECH32_CHARSET.indexOf(char);
        if (word < 0) {
            return null;
        }
        words.push(word);
    }

    // 7 words of timestamp, then tagged fields, then a 104-word signature and
    // a 6-word checksum.
    const end = words.length - 104 - 6;
    if (end < 7) {
        return null;
    }

    let timestamp = 0;
    for (let i = 0; i < 7; i++) {
        timestamp = timestamp * 32 + words[i];
    }

    const fields: Bolt11Fields = { timestamp, expiry: 3600 };
    let at = 7;
    while (at < end) {
        if (at + 3 > end) {
            return null;
        }
        const type = words[at];
        const length = words[at + 1] * 32 + words[at + 2];
        const data = words.slice(at + 3, at + 3 + length);
        if (at + 3 + length > end) {
            return null;
        }
        if (type === 1 && length === 52) {
            fields.paymentHash = wordsToHex(data);
        }
        else if (type === 23 && length === 52) {
            fields.descriptionHash = wordsToHex(data);
        }
        else if (type === 6) {
            fields.expiry = data.reduce((value, word) => value * 32 + word, 0);
        }
        at += 3 + length;
    }

    return fields;
}

export function sha256Hex(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

export type PaymentState = { paid: true; preimage?: string } | { paid: false };

export interface LightningMediator {
    // Whether this node's mediator holds the DID's Lightning wallet.
    published(did: string): Promise<boolean>;
    // Whether an invoice made for the DID is paid, or null when the mediator
    // does not know it.
    payment(did: string, paymentHash: string): Promise<PaymentState | null>;
    // An invoice for the DID from this mediator's public invoice route,
    // committed to the description, so the mediator that reports its payment
    // is the one that made it.
    invoice(did: string, amountSats: number, description: string): Promise<{ paymentRequest?: unknown; paymentHash?: unknown }>;
}

// The mediator's internal routes, which take the invoice key and never the
// admin key.
export function lightningMediator(url: string, invoiceKey: string, doFetch: typeof fetch = fetch): LightningMediator {
    const base = url.replace(/\/+$/, '');

    async function post(path: string, body: unknown): Promise<Response> {
        return doFetch(`${base}/api/v1/lightning/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Archon-Invoice-Key': invoiceKey },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(MEDIATOR_TIMEOUT_MS),
        });
    }

    return {
        async published(did: string): Promise<boolean> {
            const response = await post('recipient', { did });
            if (!response.ok) {
                throw new Error(`Lightning mediator answered ${response.status}`);
            }
            const body: any = await response.json();
            return body?.published === true;
        },

        async payment(did: string, paymentHash: string): Promise<PaymentState | null> {
            const response = await post('recipient-payment', { did, paymentHash });
            if (response.status === 404) {
                return null;
            }
            if (!response.ok) {
                throw new Error(`Lightning mediator answered ${response.status}`);
            }
            const body: any = await response.json();
            if (body?.paid !== true) {
                return { paid: false };
            }
            return typeof body.preimage === 'string' && HEX64.test(body.preimage)
                ? { paid: true, preimage: body.preimage }
                : { paid: true };
        },

        async invoice(did: string, amountSats: number, description: string) {
            const query = new URLSearchParams({ amount: String(amountSats), description });
            const response = await doFetch(`${base}/invoice/${encodeURIComponent(did)}?${query}`, {
                signal: AbortSignal.timeout(MEDIATOR_TIMEOUT_MS),
            });
            if (!response.ok) {
                throw new Error(`Lightning mediator answered ${response.status}`);
            }
            return await response.json() as { paymentRequest?: unknown; paymentHash?: unknown };
        },
    };
}

export interface PendingZap {
    did: string;
    paymentHash: string;
    // The zap request as the sender's client sent it, which the invoice
    // commits to.
    request: string;
    event: NostrEvent;
    relays: string[];
    bolt11: string;
    expiresAt: number;
}

// The zap receipt (NIP-57 Appendix E) for a paid zap.
export function zapReceipt(signer: NostrSigner, zap: PendingZap, createdAt: number, preimage?: string): NostrEvent {
    const tags: string[][] = [];
    const copied = (name: string) => zap.event.tags.find(tag => tag[0] === name);

    tags.push(copied('p')!.slice(0, 2));
    tags.push(['P', zap.event.pubkey]);
    for (const name of ['e', 'a', 'k']) {
        const tag = copied(name);
        if (tag) {
            tags.push(tag.slice(0, 2));
        }
    }
    tags.push(['bolt11', zap.bolt11]);
    tags.push(['description', zap.request]);
    if (preimage) {
        tags.push(['preimage', preimage]);
    }

    return signer.sign({ kind: 9735, created_at: createdAt, tags, content: '' });
}

// Sends a receipt to relays and reports, for each relay, whether it took it.
export type ReceiptPublisher = (receipt: NostrEvent, relays: string[]) => Promise<{ relay: string; ok: boolean }[]>;

// A signed receipt that some relays have not taken yet.
interface ReceiptDelivery {
    receipt: NostrEvent;
    relays: string[];
    // How many retries have been made.
    retries: number;
    nextAt: number;
}

export interface ZapWatcherOptions {
    mediator: LightningMediator;
    signer: NostrSigner;
    publish: ReceiptPublisher;
    now?: () => number;
    pollMs?: number;
    maxPending?: number;
}

// Pending zaps by payment hash, and the poll that publishes their receipts.
// Pending zaps by payment hash, the poll that publishes their receipts, and
// the retries of receipts that some relays did not take.
export class ZapWatcher {
    private readonly pending = new Map<string, PendingZap>();
    private readonly deliveries = new Map<string, ReceiptDelivery>();
    private readonly now: () => number;
    private readonly pollMs: number;
    private readonly maxPending: number;
    private timer: ReturnType<typeof setInterval> | null = null;
    private polling: Promise<void> | null = null;

    constructor(private readonly options: ZapWatcherOptions) {
        this.now = options.now ?? Date.now;
        this.pollMs = options.pollMs ?? ZAP_POLL_MS;
        this.maxPending = options.maxPending ?? MAX_PENDING_ZAPS;
    }

    // Zaps waiting for payment.
    get size(): number {
        return this.pending.size;
    }

    // Receipts waiting to be sent again.
    get retrying(): number {
        return this.deliveries.size;
    }

    get full(): boolean {
        return this.pending.size + this.deliveries.size >= this.maxPending;
    }

    has(paymentHash: string): boolean {
        return this.pending.has(paymentHash);
    }

    // Returns false when no more zaps can be kept.
    add(zap: PendingZap): boolean {
        if (!this.pending.has(zap.paymentHash) && this.full) {
            return false;
        }
        this.pending.set(zap.paymentHash, {
            ...zap,
            expiresAt: Math.min(zap.expiresAt, this.now() + ZAP_WATCH_MS),
        });
        return true;
    }

    start(): void {
        if (!this.timer) {
            this.timer = setInterval(() => { void this.poll(); }, this.pollMs);
            this.timer.unref?.();
        }
    }

    stop(): void {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }

    // One pass over the pending zaps and the receipts due to be sent again. A
    // pass that is still running is returned rather than started again.
    poll(): Promise<void> {
        if (!this.polling) {
            this.polling = this.pass().finally(() => { this.polling = null; });
        }
        return this.polling;
    }

    private async pass(): Promise<void> {
        // Expired zaps are dropped before any check, so slow checks cannot keep
        // them waiting.
        for (const zap of [...this.pending.values()]) {
            if (this.now() >= zap.expiresAt) {
                this.pending.delete(zap.paymentHash);
            }
        }

        const zaps = [...this.pending.values()];
        for (let i = 0; i < zaps.length; i += POLL_CONCURRENCY) {
            await Promise.all(zaps.slice(i, i + POLL_CONCURRENCY).map(zap => this.check(zap)));
        }

        const due = [...this.deliveries.entries()].filter(([, delivery]) => this.now() >= delivery.nextAt);
        for (let i = 0; i < due.length; i += POLL_CONCURRENCY) {
            await Promise.all(due.slice(i, i + POLL_CONCURRENCY).map(([paymentHash, delivery]) => this.retry(paymentHash, delivery)));
        }
    }

    private async check(zap: PendingZap): Promise<void> {
        if (this.now() >= zap.expiresAt) {
            this.pending.delete(zap.paymentHash);
            return;
        }

        let state: PaymentState | null;
        try {
            state = await this.options.mediator.payment(zap.did, zap.paymentHash);
        }
        catch (error: any) {
            console.log(`Zap ${zap.paymentHash}: payment check failed: ${error?.message ?? error}`);
            return;
        }

        if (!state?.paid || !this.pending.has(zap.paymentHash)) {
            return;
        }

        this.pending.delete(zap.paymentHash);

        const receipt = zapReceipt(this.options.signer, zap, Math.floor(this.now() / 1000), state.preimage);
        const failed = await this.send(receipt, zap.relays);

        if (failed.length === 0) {
            console.log(`Zap ${zap.paymentHash} paid; receipt ${receipt.id} sent`);
            return;
        }

        console.log(`Zap ${zap.paymentHash} paid; receipt ${receipt.id} not taken by ${failed.join(', ')}; retrying`);
        this.deliveries.set(zap.paymentHash, {
            receipt,
            relays: failed,
            retries: 0,
            nextAt: this.now() + RECEIPT_RETRY_DELAYS_MS[0],
        });
    }

    private async retry(paymentHash: string, delivery: ReceiptDelivery): Promise<void> {
        const failed = await this.send(delivery.receipt, delivery.relays);
        const retries = delivery.retries + 1;

        if (failed.length === 0) {
            this.deliveries.delete(paymentHash);
            console.log(`Zap ${paymentHash}: receipt ${delivery.receipt.id} sent on retry ${retries}`);
            return;
        }

        if (retries >= RECEIPT_RETRY_DELAYS_MS.length) {
            this.deliveries.delete(paymentHash);
            console.log(`Zap ${paymentHash}: receipt ${delivery.receipt.id} not taken by ${failed.join(', ')}; giving up`);
            return;
        }

        this.deliveries.set(paymentHash, {
            ...delivery,
            relays: failed,
            retries,
            nextAt: this.now() + RECEIPT_RETRY_DELAYS_MS[retries],
        });
    }

    // Sends the receipt and returns the relays that did not take it.
    private async send(receipt: NostrEvent, relays: string[]): Promise<string[]> {
        try {
            const results = await this.options.publish(receipt, relays);
            const taken = new Set(results.filter(result => result.ok).map(result => result.relay));
            return relays.filter(relay => !taken.has(relay));
        }
        catch (error: any) {
            console.log(`Receipt ${receipt.id}: sending failed: ${error?.message ?? error}`);
            return relays;
        }
    }
}

export interface Zaps {
    signer: NostrSigner;
    mediator: LightningMediator;
    watcher: ZapWatcher;
}
