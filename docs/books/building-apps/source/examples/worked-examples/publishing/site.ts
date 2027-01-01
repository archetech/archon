import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import { IndexerClient, MemeplexClient, allows, liveGrants } from '@didcid/memeplex/client';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor, startIndexer } from '../../publishing/node.js';

// A publishing site: a Memeplex client with an identity of its own. Users sign
// in with their wallets and grant the site the right to publish posts for
// them; the site publishes under their grants and lists what they published
// from an indexer.
//
// The site runs on a wallet of its own, and names its identity in each
// challenge, grant request and publication.
export class PublishingSite {
    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();
    // Who each session token belongs to, until it expires. A request carries
    // only the token; the site looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();
    private readonly client: MemeplexClient;
    private readonly reader: IndexerClient;

    constructor(private readonly keymaster: Keymaster, gatekeeper: GatekeeperInterface, indexer: string, private readonly name: string) {
        this.client = new MemeplexClient({ keymaster, gatekeeper, identity: name });
        this.reader = new IndexerClient(indexer);
    }

    // A challenge, and a secret for whoever asked for it, which a web app
    // keeps in the browser as a cookie. The response is an asset on the node,
    // so anyone can read its DID; only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge({}, { controller: this.name, validUntil: new Date(expires).toISOString() });
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the site's, once, if the
    // request carries the secret given with that challenge, and returns a
    // session token for them.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.match || !verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this site');
        }
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder };
    }

    private userOf(token: string): string {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now()) {
            throw new Error('sign in first');
        }
        return session.did;
    }

    private readonly links = new Map<string, Promise<{ link: string, expires: number }>>();

    // A grant request for a signed-in user's wallet, as a link: one for each
    // user, reused until the request expires (an hour after it was made), so
    // a retry or a second page view offers the same request.
    async grantLink(token: string): Promise<string> {
        const user = this.userOf(token);
        let made = this.links.get(user);
        const current = made && await made.catch(() => undefined);
        if (!current || current.expires <= Date.now()) {
            made = (async () => {
                const { did, link } = await this.keymaster.memeplexRequestGrant(this.name, { actions: ['memeplex:post'], identity: this.name });
                const validUntil = (await this.keymaster.resolveDID(did)).didDocumentRegistration?.validUntil;
                return { link, expires: validUntil ? Date.parse(validUntil) : 0 };
            })();
            made.catch(() => this.links.delete(user));
            this.links.set(user, made);
            return (await made).link;
        }
        return current.link;
    }

    // The grant the site publishes a user's post under: the earliest of the
    // user's grants to the site that is in force and allows posts. A grant
    // counts from when its creation is anchored.
    private async grantFor(user: string): Promise<string | undefined> {
        const live = liveGrants(await this.client.grantsFrom(user));
        return live.find(grant => grant.user === user && allows(grant, 'post'))?.did;
    }

    async publish(token: string, text: string): Promise<string> {
        const user = this.userOf(token);
        const grant = await this.grantFor(user);
        if (!grant) {
            throw new Error('no grant from this user is in force');
        }
        return this.keymaster.memeplexPublish({ kind: 'post', text }, { grant, identity: this.name });
    }

    // A user's posts as the indexer lists them: published, newest first.
    async posts(user: string): Promise<string[]> {
        const { publications } = await this.reader.timeline([user]);
        return publications.map(publication => String(publication.memeplex?.text));
    }
}

// Compares two secrets in a time that does not depend on where they differ.
export function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function site({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // The node in this process runs no chain mediator or indexer, so the
    // example anchors and serves the indexer itself (chapter 10).
    const indexer = await startIndexer(gatekeeper);
    try {
        await keymaster.createId('Garden Notes');
        const notes = new PublishingSite(keymaster, gatekeeper, indexer.url, 'Garden Notes');

        const alicesWallet = await newKeymaster();
        const alice = await alicesWallet.createId('Alice');
        const bobsWallet = await newKeymaster();
        await bobsWallet.createId('Bob');

        const signIn = async (wallet: Keymaster) => {
            const { challenge, secret } = await notes.challenge();
            return notes.signIn(await wallet.createResponse(challenge), secret);
        };
        const failure = (work: Promise<unknown>) => work.then(() => 'done', (error: Error) => error.message);

        // Alice signs in, and her wallet grants the site the link it shows her.
        const aliceIn = await signIn(alicesWallet);
        log('Alice signs in:', aliceIn.did === alice);
        const link = await notes.grantLink(aliceIn.token);
        log('The site shows:', link);
        log('The same request again:', await notes.grantLink(aliceIn.token) === link);
        await alicesWallet.createGrant(link);
        log('Before her grant is anchored:', await failure(notes.publish(aliceIn.token, 'Too soon.')));
        await anchor(gatekeeper);

        // The site publishes for Alice. Her posts are hers: she is their author.
        await notes.publish(aliceIn.token, 'The tomatoes are in.');
        await notes.publish(aliceIn.token, 'First beans today.');

        // Bob signs in too, and has granted nothing.
        const bobIn = await signIn(bobsWallet);
        log('Bob publishes:', await failure(notes.publish(bobIn.token, 'Hello.')));

        // A response's DID is public, so someone who finds Alice's next
        // response on the node can submit it, but not the secret her browser
        // holds.
        const asked = await notes.challenge();
        const alicesAnswer = await alicesWallet.createResponse(asked.challenge);
        log('A stranger submits her answer:', await failure(notes.signIn(alicesAnswer, 'guessed')));
        log('Alice signs in with it:', (await notes.signIn(alicesAnswer, asked.secret)).did === alice);

        // A post counts once it is anchored and the indexer has read it.
        await indexer.poll();
        log('Before the block:', await notes.posts(alice));
        await anchor(gatekeeper);
        await indexer.poll();
        // Both posts are in one block, which the indexer lists in DID order,
        // so they are sorted here to print the same on every run.
        log('Alice\'s posts:', (await notes.posts(alice)).sort());
    }
    finally {
        await indexer.close();
    }
}
