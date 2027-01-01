import type { Book } from '../../../../lib/book.js';

export default async function revoke({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');
    const schema = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
    });

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema, claims: { membership: 'gold' } }),
    );
    await alicesWallet.acceptCredential(credential);

    const check = async () => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        const verified = await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge));
        return verified.match;
    };
    log('Before:', await check());

    // The issuer changes the claims. The credential keeps its DID, and Alice
    // reads the new claims there.
    const vc = await issuer.getCredential(credential);
    vc!.credentialSubject!.membership = 'silver';
    await issuer.updateCredential(credential, vc!);
    log('Updated claims:', (await alicesWallet.getCredential(credential))!.credentialSubject!.membership);
    log('After the update:', await check());

    // The issuer revokes it: the credential's DID is deleted, and a
    // presentation of it no longer verifies.
    await issuer.revokeCredential(credential);
    log('After revocation:', await check());
    const read = await alicesWallet.getCredential(credential).then(() => 'yes', (error: Error) => `no (${error.message})`);
    log('Alice can still read it:', read);

    // listRevocations lists the deletions on a chain registry that wait to be
    // anchored. On hyperswarm, which anchors nothing, there are none to wait
    // for.
    log('Waiting to be anchored:', await issuer.listRevocations());
}
