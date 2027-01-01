import type { Book } from '../../../../lib/book.js';

// An issuer, a holder and a verifier, each with a wallet of their own.
export default async function issueAndVerify({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    // The issuer publishes a schema: the kind of credential it issues.
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    log('Schema', schema);

    // It binds a credential to Alice, with the claims it makes, and issues it.
    const bound = await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } });
    const credential = await issuer.issueCredential(bound);
    log('Issued', credential);

    // The node holds the credential encrypted to Alice and the issuer.
    const stored = await issuer.resolveDID(credential);
    log('What the node stores:', Object.keys(stored.didDocumentData as object));

    // Alice's wallet accepts it, and it is among the credentials she holds.
    log('Accepted:', await alicesWallet.acceptCredential(credential));
    log('Held:', (await alicesWallet.listCredentials()).includes(credential));
    const vc = await alicesWallet.getCredential(credential);
    log('Claims:', vc!.credentialSubject);

    // The verifier asks for a credential of that schema from that issuer.
    const challenge = await verifiersWallet.createChallenge({
        credentials: [{ schema, issuers: [club] }],
    });

    // Alice's wallet answers with the credential that meets the request.
    const response = await alicesWallet.createResponse(challenge);

    // The verifier checks the answer. Only a match counts.
    const verified = await verifiersWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is Alice:', verified.responder === alice);
    log('Requested', verified.requested, 'fulfilled', verified.fulfilled);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Presented by the issuer asked for:', presented.issuer === club, 'membership:', presented.credentialSubject.membership);
    }

    // A wallet without such a credential answers too, and does not match.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const bobs = await verifiersWallet.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob matches:', bobs.match, 'fulfilled', bobs.fulfilled);

    // Alice can list the credential on her own DID. Without `reveal`, the
    // claims are left out and only the subject is shown.
    const listed = await alicesWallet.publishCredential(credential);
    log('Listed on her DID:', (listed as { credentialSubject: unknown }).credentialSubject);
}
