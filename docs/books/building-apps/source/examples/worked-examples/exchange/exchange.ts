import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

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

// What an answer to one of the exchange's challenges is for: one action, on
// one item, and for buying or listing, at one price.
export type Terms =
    | { action: 'offer', item: string, price: number, adultsOnly: boolean }
    | { action: 'buy', item: string, price: number, adultsOnly: boolean }
    | { action: 'withdraw', item: string };

// The chain that items are held on. Until a transfer is anchored, a competing
// transfer signed by the same controller can replace it, so the exchange
// counts an item as its own only once the transfer to it is anchored.
export const REGISTRY = 'BTC:mainnet';

const NAME = 'Exchange';
const LIFETIME = 10 * 60 * 1000;
const AGE_REFUSED = 'this item is for adults: show a credential that you are over 18';

// An exchange that holds what it sells. A seller transfers an item, an asset
// on a chain registry, to the exchange, and lists it once the transfer is
// anchored; the exchange transfers it to whoever buys it, or back to the
// seller who withdraws it. Only an asset's controller can transfer it, so
// holding the items is what lets the exchange deliver one once it has been
// paid, without waiting on the seller.
export class Exchange {
    private readonly listings = new Map<string, Listing>();
    // Challenges this exchange gave out and has not seen answered, each with
    // what it is for, the secret given to whoever asked for it, and for
    // buying, the listing it was given for.
    private readonly asked = new Map<string, { expires: number, secret: string, terms: Terms, listing?: Listing }>();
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

    // A challenge to answer before listing, withdrawing or buying, for that
    // action on that item and at that price alone, which its description
    // states so that the user's wallet shows what they are agreeing to. A
    // challenge to buy is at the item's price now, and one for an item for
    // adults asks for a credential of the age schema from an issuer the
    // exchange trusts. It comes with a secret for whoever asked for it: the
    // response is an asset on the node, so anyone can read its DID, and only
    // the secret shows that the one acting is the one who asked.
    async challenge(request: { action: 'offer', item: string, price: number, adultsOnly?: boolean } | { action: 'buy' | 'withdraw', item: string }): Promise<{ challenge: string, secret: string }> {
        let terms: Terms;
        let listing: Listing | undefined;
        if (request.action === 'offer') {
            if (!Number.isSafeInteger(request.price) || request.price <= 0) {
                throw new Error('a price is a whole number of sats above 0');
            }
            terms = { action: 'offer', item: request.item, price: request.price, adultsOnly: request.adultsOnly ?? false };
        } else if (request.action === 'buy') {
            listing = this.listings.get(request.item);
            if (!listing) {
                throw new Error('not for sale');
            }
            terms = { action: 'buy', item: listing.item, price: listing.price, adultsOnly: listing.adultsOnly };
        } else {
            terms = { action: 'withdraw', item: request.item };
        }
        let description = `Withdraw ${terms.item}`;
        if (terms.action === 'offer') {
            description = `List ${terms.item} for ${terms.price} sats${terms.adultsOnly ? ', for adults only' : ''}`;
        } else if (terms.action === 'buy') {
            description = `Buy ${terms.item} for ${terms.price} sats`;
        }

        const now = Date.now();
        for (const [old, { expires }] of this.asked) {
            if (expires <= now) this.asked.delete(old);
        }
        const expires = now + LIFETIME;
        const ofAge = terms.action === 'buy' && terms.adultsOnly;
        const challenge = await this.keymaster.createChallenge(
            { description, ...(ofAge && { credentials: [{ schema: this.age.schema, issuers: this.age.issuers }] }) },
            { controller: NAME, validUntil: new Date(expires).toISOString() });
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret, terms, listing });
        return { challenge, secret };
    }

    // Checks an answer to one of this exchange's challenges, once, with the
    // secret given with it, and returns who answered, what the answer is for
    // and the credentials they presented.
    private async answer(response: string, secret: string): Promise<{ responder: string, terms: Terms, listing?: Listing, vps: unknown[] }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: NAME });
        const asked = this.asked.get(verified.challenge);
        if (!verified.responder || !asked || asked.expires <= Date.now() || !sameSecret(asked.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this exchange');
        }
        if (!verified.match) {
            throw new Error(asked.terms.action === 'buy' && asked.terms.adultsOnly ? AGE_REFUSED : 'the answer does not meet the challenge');
        }
        return { responder: verified.responder, terms: asked.terms, listing: asked.listing, vps: verified.vps ?? [] };
    }

    // Who transferred an item to the exchange: the controller of the version
    // before the item's latest, which signed the transfer. Null unless the
    // exchange holds the item and received it in its latest version, on the
    // chain registry. A transfer that no block has anchored yet has no upper
    // bound, and the exchange does not count it, because a competing
    // transfer from the same version could still replace it.
    private async sellerOf(item: string): Promise<string | null> {
        const [versions] = await this.gatekeeper.resolveVersions([item]);
        const latest = versions.at(-1);
        const before = versions.at(-2);
        if (latest?.didDocumentRegistration?.type !== 'asset' || latest.didDocumentRegistration.registry !== REGISTRY || latest.didDocument?.controller !== this.did) {
            return null;
        }
        if (!latest.didDocumentMetadata?.timestamp?.upperBound) {
            throw new Error('the transfer to the exchange is not anchored yet');
        }
        return before?.didDocument?.controller ?? null;
    }

    // The seller has transferred the item to the exchange, the transfer is
    // anchored, and the seller lists it, with an answer that shows they are
    // the one who transferred it and the price they agreed to.
    async offer(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'offer') {
            throw new Error('this answer is not for listing');
        }
        const { item, price, adultsOnly } = terms;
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
    async withdraw(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'withdraw') {
            throw new Error('this answer is not for withdrawing');
        }
        const { item } = terms;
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

    // Sells an item to whoever answered the challenge, at the price the
    // challenge stated. verifyResponse checks that a credential matches the
    // schema and an issuer asked for and is not revoked, but not its dates or
    // what it says, so the exchange checks those itself (chapter 6).
    async buy(response: string, secret: string): Promise<void> {
        const { responder, terms, listing: askedFor, vps } = await this.answer(response, secret);
        if (terms.action !== 'buy') {
            throw new Error('this answer is not for buying');
        }
        const { item } = terms;
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing) {
                throw new Error('not for sale');
            }
            // The listing must be the one the challenge was given for: an item
            // withdrawn and listed again, even at the same price, is a new
            // listing.
            if (listing !== askedFor) {
                throw new Error('the listing has changed: ask for a new challenge');
            }
            if (listing.adultsOnly && !this.adult(terms.adultsOnly, vps)) {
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
    // issuer the exchange trusts, that says they are over 18 and is in force
    // now. verifyResponse keeps only credentials issued to the responder.
    private adult(ofAge: boolean, vps: unknown[]): boolean {
        const now = new Date();
        const shown = vps as { validFrom?: string, validUntil?: string, credentialSubject?: { over18?: unknown } }[];
        return ofAge && shown.some(vc => vc.credentialSubject?.over18 === true &&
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

    // Transfers an item that was paid for. The transfer to the exchange was
    // anchored before the item was listed, so nobody else can move it while
    // the exchange holds it. A transfer that fails is tried again, and a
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

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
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

    // Each action is answered with a challenge for it alone, and the secret
    // that came with the challenge.
    const answer = async (wallet: Keymaster, request: Parameters<Exchange['challenge']>[0]) => {
        const { challenge, secret } = await market.challenge(request);
        return [await wallet.createResponse(challenge), secret] as const;
    };
    const attempt = (action: Promise<unknown>, done = 'done') => action.then(() => done, (error: Error) => error.message);

    // Carol makes two items on the chain and transfers them to the exchange.
    // She can list them only once the transfers are anchored.
    const print = await carolsWallet.createAsset({ item: 'Print of "Harbour at dawn", 1 of 10' }, { controller: 'Carol', registry: REGISTRY });
    const wine = await carolsWallet.createAsset({ item: 'Voucher for a case of wine' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(print, market.did);
    await carolsWallet.transferAsset(wine, market.did);
    log('Carol lists the print before the block:', await attempt(market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }))));
    await anchor(gatekeeper);
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: wine, price: 60, adultsOnly: true }));
    log('Listed:', market.list().map(({ price, adultsOnly }) => ({ price, adultsOnly })));

    // Alice asks to buy the print. The challenge states the item and price,
    // which her wallet shows her before she answers.
    const { challenge, secret } = await market.challenge({ action: 'buy', item: print });
    log('Alice is asked:', (await alicesWallet.resolveAsset(challenge) as { challenge: { description: string } }).challenge.description);
    const response = await alicesWallet.createResponse(challenge);

    // Her answer is an asset on the node, so anyone can find it, but only
    // her browser holds the secret.
    log('A stranger uses her answer:', await attempt(market.buy(response, 'guessed')));

    // Alice buys the print. It is hers now, and Carol is owed its price.
    await market.buy(response, secret);
    log('The print is held by:', names.get((await gatekeeper.resolveDID(print)).didDocument?.controller ?? ''));

    // Its history shows each controller: Carol made it, the exchange held
    // it, Alice holds it.
    const [versions] = await gatekeeper.resolveVersions([print]);
    log('Held by, version by version:', versions.map(version => names.get(version.didDocument?.controller ?? '')));

    // Bob has no age credential, so he cannot buy the wine.
    const buyWine = async (wallet: Keymaster) => attempt(market.buy(...await answer(wallet, { action: 'buy', item: wine })), 'bought');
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
    const vase = await carolsWallet.createAsset({ item: 'Glazed vase' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(vase, market.did);
    await anchor(gatekeeper);
    // Someone who did not transfer an item cannot list it.
    log('Bob lists the vase:', await attempt(market.offer(...await answer(bobsWallet, { action: 'offer', item: vase, price: 1 }))));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: vase, price: 30 }));
    log('Alice buys the vase:', await attempt(market.buy(...await answer(alicesWallet, { action: 'buy', item: vase }))),
        '- still listed:', market.list().some(listing => listing.item === vase));

    // Bob asks to buy the vase at 30, then Carol withdraws it and the
    // exchange gives it back. His answer was for that listing, which is gone.
    const bobsAnswer = await answer(bobsWallet, { action: 'buy', item: vase });
    await market.withdraw(...await answer(carolsWallet, { action: 'withdraw', item: vase }));
    log('The vase is held by:', names.get((await gatekeeper.resolveDID(vase)).didDocument?.controller ?? ''));
    log('Bob buys the vase:', await attempt(market.buy(...bobsAnswer)));

    log('Owed to Carol:', market.payoutOf(carol), 'items owed:', market.owedCount(), 'payments unsettled:', market.unsettledCount());
}
