import type { Book } from '../../../../lib/book.js';

// An issuer changes the kind of credential it issues: first by adding a field
// to its schema, then by moving to a new schema.
export default async function schemaVersions({ keymaster, newKeymaster, log }: Book) {
    const issuer = keymaster;
    const club = await issuer.createId('Garden Club');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    const verifiersWallet = await newKeymaster();
    await verifiersWallet.createId('Seed Library');

    const v1 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' } },
        required: ['membership'],
    });
    const credential = await issuer.issueCredential(
        await issuer.bindCredential(alice, { schema: v1, claims: { membership: 'gold' } }));
    await alicesWallet.acceptCredential(credential);

    const asks = async (schema: string) => {
        const challenge = await verifiersWallet.createChallenge({ credentials: [{ schema, issuers: [club] }] });
        return (await verifiersWallet.verifyResponse(await alicesWallet.createResponse(challenge))).match;
    };
    log('Matches the first schema:', await asks(v1));

    // A compatible change: the schema gains an optional field. The schema
    // keeps its DID, so the credential still names it and still matches.
    await issuer.setSchema(v1, {
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { membership: { type: 'string' }, since: { type: 'string' } },
        required: ['membership'],
    });
    log('After adding a field, still matches:', await asks(v1));
    log('A new template has:', Object.keys(await issuer.createTemplate(v1)));

    // An incompatible change gets a new schema DID, so a verifier can tell
    // the two kinds apart.
    const v2 = await issuer.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { level: { type: 'integer' }, since: { type: 'string' } },
        required: ['level'],
    });

    // The issuer moves Alice's credential to it: same DID, new schema and
    // claims, signed again. Alice's wallet reads the new content there.
    const vc = (await issuer.getCredential(credential))!;
    vc.credentialSchema = { id: v2, type: 'JsonSchema' };
    vc.credentialSubject = { id: alice, level: 3, since: '2026-01-01' };
    await issuer.updateCredential(credential, vc);
    log('Alice holds:', (await alicesWallet.getCredential(credential))!.credentialSubject);

    log('Matches the first schema:', await asks(v1), 'the second:', await asks(v2));
}
