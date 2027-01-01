import type { Book } from '../../../../lib/book.js';

const tick = () => new Promise(resolve => setTimeout(resolve, 20));

export default async function pastTime({ keymaster, newKeymaster, log }: Book) {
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

    const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
    const response = await alicesWallet.createResponse(challenge);
    log('Verified when answered:', (await verifiersWallet.verifyResponse(response)).match);

    // The verifier notes when it checked, and the credential is revoked later.
    await tick();
    const checkedAt = new Date().toISOString();
    await tick();
    await issuer.revokeCredential(credential);

    log('Verified now:', (await verifiersWallet.verifyResponse(response)).match);

    // As of the time it was checked, every DID the check reads is resolved as
    // it was then, and the answer was valid.
    const then = await verifiersWallet.verifyResponse(response, { versionTime: checkedAt });
    log('Verified as of', checkedAt, then.match);
}
