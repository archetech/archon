import { randomUUID } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';

// How the exchange is paid. A real exchange takes ecash with receiveCashu or
// a Lightning payment (chapter 9), as the paid API does; the example passes
// in a ledger so that it runs without a mint.
export interface Payments {
    // Takes the amount from the buyer, once for each reference. 'refused'
    // means nothing was taken; a throw means the outcome is not known, as
    // after a timeout.
    take(from: string, amount: number, reference: string): Promise<'paid' | 'refused'>;
    // What became of the payment with that reference, or a throw while that
    // is still not known.
    outcome(reference: string): Promise<'paid' | 'refused'>;
}

export interface Listing {
    item: string;
    seller: string;
    price: number;
    adultsOnly: boolean;
}

const NAME = 'Exchange';
const LIFETIME = 10 * 60 * 1000;
const AGE_REFUSED = 'this item is for adults: show a credential that you are over 18';

// An exchange that holds what it sells. A seller transfers an item, an asset,
// to the exchange and then lists it; the exchange transfers it to whoever
// buys it, or back to the seller who withdraws it. Only an asset's controller
// can transfer it, so holding the items is what lets the exchange deliver one
// once it has been paid, without waiting on the seller.
export class Exchange {
    private readonly listings = new Map<string, Listing>();
    // Challenges this exchange gave out and has not seen answered, with
    // whether each asks for an age credential.
    private readonly asked = new Map<string, { expires: number, ofAge: boolean }>();
    // Items owed and not yet transferred: to a buyer who paid, or back to a
    // seller who withdrew.
    private readonly owed = new Map<string, string>();
    // Items whose payment has an unknown outcome, kept off sale until it is
    // settled.
    private readonly unsettled = new Map<string, { listing: Listing, buyer: string, reference: string }>();
    // What the exchange owes each seller for what it sold.
    private readonly payouts = new Map<string, number>();

    private constructor(
        private readonly keymaster: Keymaster,
        private readonly gatekeeper: GatekeeperInterface,
        private readonly payments: Payments,
        // The credential that proves a buyer's age: its schema, and the
        // issuers whose word the exchange takes for it.
        private readonly age: { schema: string, issuers: string[] },
        readonly did: string,
    ) {}

    // Listing, withdrawing, buying, settling and delivering take turns: each
    // reads what the exchange holds and changes it, across awaits, and one
    // must not act on what another is changing. A busy exchange takes turns
    // per item instead, so that a slow payment holds up only its own item.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    static async create(keymaster: Keymaster, gatekeeper: GatekeeperInterface, payments: Payments, age: { schema: string, issuers: string[] }): Promise<Exchange> {
        return new Exchange(keymaster, gatekeeper, payments, age, await keymaster.createId(NAME));
    }

    // Copies, so that a caller cannot change a listing.
    list(): Listing[] {
        return [...this.listings.values()].map(listing => ({ ...listing }));
    }

    payoutOf(seller: string): number {
        return this.payouts.get(seller) ?? 0;
    }

    owedCount(): number {
        return this.owed.size;
    }

    unsettledCount(): number {
        return this.unsettled.size;
    }

    // A challenge to answer before listing, withdrawing or buying. One for
    // an item for adults asks for a credential of the age schema from an
    // issuer the exchange trusts.
    async challenge(ofAge = false): Promise<string> {
        const now = Date.now();
        for (const [old, { expires }] of this.asked) {
            if (expires <= now) this.asked.delete(old);
        }
        const expires = now + LIFETIME;
        const challenge = await this.keymaster.createChallenge(
            ofAge ? { credentials: [{ schema: this.age.schema, issuers: this.age.issuers }] } : {},
            { controller: NAME, validUntil: new Date(expires).toISOString() });
        this.asked.set(challenge, { expires, ofAge });
        return challenge;
    }

    // Checks an answer to one of this exchange's challenges, once, and
    // returns who answered and the credentials they presented.
    private async answer(response: string): Promise<{ responder: string, ofAge: boolean, vps: unknown[] }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: NAME });
        const asked = this.asked.get(verified.challenge);
        if (!verified.responder || !asked || asked.expires <= Date.now() || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this exchange');
        }
        if (!verified.match) {
            throw new Error(asked.ofAge ? AGE_REFUSED : 'the answer does not meet the challenge');
        }
        return { responder: verified.responder, ofAge: asked.ofAge, vps: verified.vps ?? [] };
    }

    // Who transferred an item to the exchange: the controller of the version
    // before the item's latest, which signed the transfer. Null unless the
    // exchange holds the item and received it in its latest version.
    private async sellerOf(item: string): Promise<string | null> {
        const [versions] = await this.gatekeeper.resolveVersions([item]);
        const latest = versions.at(-1);
        const before = versions.at(-2);
        if (latest?.didDocumentRegistration?.type !== 'asset' || latest.didDocument?.controller !== this.did) {
            return null;
        }
        return before?.didDocument?.controller ?? null;
    }

    // The seller has transferred the item to the exchange and lists it, with
    // an answer that shows they are the one who transferred it.
    async offer(item: string, price: number, adultsOnly: boolean, response: string): Promise<void> {
        if (!Number.isSafeInteger(price) || price <= 0) {
            throw new Error('a price is a whole number of sats above 0');
        }
        const { responder } = await this.answer(response);
        await this.inTurn(async () => {
            const seller = await this.sellerOf(item);
            if (!seller || seller !== responder) {
                throw new Error('the exchange does not hold this item for you');
            }
            if (this.listings.has(item) || this.owed.has(item) || this.unsettled.has(item)) {
                throw new Error('already listed or sold');
            }
            this.listings.set(item, { item, seller, price, adultsOnly });
        });
    }

    // The seller takes an item back before it is sold.
    async withdraw(item: string, response: string): Promise<void> {
        const { responder } = await this.answer(response);
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing || listing.seller !== responder) {
                throw new Error('not your listing');
            }
            // The item is owed back to the seller from now on, and transferred
            // as a sold item is, so a transfer that fails is tried again.
            this.listings.delete(item);
            this.owed.set(item, listing.seller);
            await this.transfer(item);
        });
    }

    // Sells an item to whoever answered the challenge. verifyResponse checks
    // that a credential matches the schema and an issuer asked for and is not
    // revoked, but not its dates or what it says, so the exchange checks
    // those itself (chapter 6).
    async buy(item: string, response: string): Promise<void> {
        const { responder, ofAge, vps } = await this.answer(response);
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing) {
                throw new Error('not for sale');
            }
            if (listing.adultsOnly && !this.adult(responder, ofAge, vps)) {
                throw new Error(AGE_REFUSED);
            }
            // Only a payment refused puts the item back on sale: one whose
            // outcome is not known keeps it off sale until it is settled, so
            // that it is not sold twice.
            this.listings.delete(item);
            const reference = randomUUID();
            let outcome;
            try {
                outcome = await this.payments.take(responder, listing.price, reference);
            } catch (error) {
                this.unsettled.set(item, { listing, buyer: responder, reference });
                throw error;
            }
            this.record(item, listing, responder, outcome);
            await this.transfer(item);
        });
    }

    // Whether the responder showed a credential of the age schema, from an
    // issuer the exchange trusts, that names them, says they are over 18 and
    // is in force now.
    private adult(responder: string, ofAge: boolean, vps: unknown[]): boolean {
        const now = new Date();
        const shown = vps as { validFrom?: string, validUntil?: string, credentialSubject?: { id?: string, over18?: unknown } }[];
        return ofAge && shown.some(vc => vc.credentialSubject?.id === responder &&
            vc.credentialSubject.over18 === true &&
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
    }

    // Asks again what became of a payment whose outcome was not known, by its
    // reference, and sells or relists the item accordingly.
    async settle(item: string): Promise<void> {
        await this.inTurn(async () => {
            const pending = this.unsettled.get(item);
            if (!pending) {
                return;
            }
            const outcome = await this.payments.outcome(pending.reference);
            this.unsettled.delete(item);
            this.record(item, pending.listing, pending.buyer, outcome);
            await this.transfer(item);
        });
    }

    // Puts a refused item back on sale, or records a paid one as owed to its
    // buyer and its price as owed to the seller.
    private record(item: string, listing: Listing, buyer: string, outcome: 'paid' | 'refused'): void {
        if (outcome === 'refused') {
            this.listings.set(item, listing);
            throw new Error('payment refused');
        }
        this.owed.set(item, buyer);
        this.payouts.set(listing.seller, (this.payouts.get(listing.seller) ?? 0) + listing.price);
    }

    // Transfers an item that was paid for. Nobody else can move it while the
    // exchange holds it, so a transfer that fails is tried again, and a
    // second try after a transfer that did happen changes nothing:
    // transferAsset returns true when the asset already has that controller.
    deliver(item: string): Promise<void> {
        return this.inTurn(() => this.transfer(item));
    }

    private async transfer(item: string): Promise<void> {
        const buyer = this.owed.get(item);
        if (buyer && await this.keymaster.transferAsset(item, buyer)) {
            this.owed.delete(item);
        }
    }
}

export default async function exchange({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // An issuer that checks people's age, for example from an identity
    // document, and issues a credential saying only that they are over 18.
    const issuersWallet = await newKeymaster();
    const issuer = await issuersWallet.createId('Age Check');
    const schema = await issuersWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { over18: { type: 'boolean' } },
        required: ['over18'],
    });

    // The exchange is paid from a ledger in this run.
    const balances = new Map<string, number>();
    const outcomes = new Map<string, 'paid' | 'refused'>();
    const payments: Payments = {
        async take(from, amount, reference) {
            const known = outcomes.get(reference);
            if (known) {
                return known;
            }
            const balance = balances.get(from) ?? 0;
            const outcome = balance < amount ? 'refused' : 'paid';
            if (outcome === 'paid') {
                balances.set(from, balance - amount);
            }
            outcomes.set(reference, outcome);
            return outcome;
        },
        async outcome(reference) {
            const known = outcomes.get(reference);
            if (!known) {
                throw new Error('no such payment');
            }
            return known;
        },
    };
    const market = await Exchange.create(keymaster, gatekeeper, payments, { schema, issuers: [issuer] });

    const carolsWallet = await newKeymaster();
    const carol = await carolsWallet.createId('Carol');
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    balances.set(alice, 100);
    balances.set(bob, 100);
    const names = new Map([[carol, 'Carol'], [alice, 'Alice'], [bob, 'Bob'], [market.did, 'Exchange']]);

    // Carol makes two items, transfers them to the exchange and lists them.
    const print = await carolsWallet.createAsset({ item: 'Print of "Harbour at dawn", 1 of 10' }, { controller: 'Carol' });
    const wine = await carolsWallet.createAsset({ item: 'Voucher for a case of wine' }, { controller: 'Carol' });
    for (const [item, price, adultsOnly] of [[print, 40, false], [wine, 60, true]] as const) {
        await carolsWallet.transferAsset(item, market.did);
        await market.offer(item, price, adultsOnly, await carolsWallet.createResponse(await market.challenge()));
    }
    log('Listed:', market.list().map(({ price, adultsOnly }) => ({ price, adultsOnly })));

    // Alice buys the print. It is hers now, and Carol is owed its price.
    await market.buy(print, await alicesWallet.createResponse(await market.challenge()));
    log('The print is held by:', names.get((await gatekeeper.resolveDID(print)).didDocument?.controller ?? ''));

    // Its history shows each controller: Carol made it, the exchange held
    // it, Alice holds it.
    const [versions] = await gatekeeper.resolveVersions([print]);
    log('Held by, version by version:', versions.map(version => names.get(version.didDocument?.controller ?? '')));

    // Bob has no age credential, so he cannot buy the wine.
    const buyWine = async (wallet: Keymaster) => {
        try {
            await market.buy(wine, await wallet.createResponse(await market.challenge(true)));
            return 'bought';
        } catch (error) {
            return (error as Error).message;
        }
    };
    log('Bob buys the wine:', await buyWine(bobsWallet));

    // The issuer checked Bob's age, but his credential is valid only from
    // next week. verifyResponse matches it; the exchange's own date check
    // refuses it.
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await bobsWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(bob, { schema, claims: { over18: true }, validFrom: nextWeek })));
    log('Bob buys the wine with a credential not yet valid:', await buyWine(bobsWallet));

    // Alice holds a credential in force and buys it. The exchange learns only
    // what the credential says: that the issuer found her over 18.
    await alicesWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(alice, { schema, claims: { over18: true } })));
    const [held] = await alicesWallet.listCredentials();
    log('What her credential says:', (await alicesWallet.getCredential(held))?.credentialSubject);
    log('Alice buys the wine:', await buyWine(alicesWallet));
    log('The wine is held by:', names.get((await gatekeeper.resolveDID(wine)).didDocument?.controller ?? ''));

    // Alice has spent her 100. A buyer who cannot pay gets nothing, and the
    // item goes back on sale.
    const vase = await carolsWallet.createAsset({ item: 'Glazed vase' }, { controller: 'Carol' });
    await carolsWallet.transferAsset(vase, market.did);
    // Someone who did not transfer an item cannot list it.
    try {
        await market.offer(vase, 1, false, await bobsWallet.createResponse(await market.challenge()));
    } catch (error) {
        log('Bob lists the vase:', (error as Error).message);
    }
    await market.offer(vase, 30, false, await carolsWallet.createResponse(await market.challenge()));
    try {
        await market.buy(vase, await alicesWallet.createResponse(await market.challenge()));
    } catch (error) {
        log('Alice buys the vase:', (error as Error).message, '- still listed:', market.list().some(listing => listing.item === vase));
    }

    // Carol withdraws the vase, and the exchange gives it back.
    await market.withdraw(vase, await carolsWallet.createResponse(await market.challenge()));
    log('The vase is held by:', names.get((await gatekeeper.resolveDID(vase)).didDocument?.controller ?? ''));

    log('Owed to Carol:', market.payoutOf(carol), 'items owed:', market.owedCount(), 'payments unsettled:', market.unsettledCount());
}
