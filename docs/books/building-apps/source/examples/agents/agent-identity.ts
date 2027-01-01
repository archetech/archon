import type { Book } from '../../../../lib/book.js';

// An organization runs an AI agent. The agent has an identity of its own, in
// its own wallet, and a credential from the organization says who operates
// it. A service asks the agent to prove that before it deals with it.
export default async function agentIdentity({ keymaster, newKeymaster, log }: Book) {
    const operatorsWallet = keymaster;
    const operator = await operatorsWallet.createId('Example Labs');

    // The agent's wallet is the one the agent uses, on the machine it runs on.
    // It holds the agent's keys and no one else's.
    const agentsWallet = await newKeymaster();
    const agent = await agentsWallet.createId('Research agent');

    // The operator states, in a credential to the agent's DID, that it
    // operates the agent and what for.
    const schema = await operatorsWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { operatedBy: { type: 'string' }, purpose: { type: 'string' } },
        required: ['operatedBy', 'purpose'],
    });
    const bound = await operatorsWallet.bindCredential(agent, {
        schema,
        claims: { operatedBy: 'Example Labs', purpose: 'Literature search' },
    });
    const credential = await operatorsWallet.issueCredential(bound);
    log('Accepted:', await agentsWallet.acceptCredential(credential));

    // A service that wants to know who stands behind an agent asks for a
    // credential of that schema from that operator.
    const servicesWallet = await newKeymaster();
    await servicesWallet.createId('Example service');
    const challenge = await servicesWallet.createChallenge({
        credentials: [{ schema, issuers: [operator] }],
    });

    // The agent answers with its own key.
    const response = await agentsWallet.createResponse(challenge);
    const verified = await servicesWallet.verifyResponse(response);
    log('Match:', verified.match, 'responder is the agent:', verified.responder === agent);
    if (verified.match) {
        const [presented] = verified.vps as { issuer: string, credentialSubject: Record<string, unknown> }[];
        log('Operated by:', presented.credentialSubject.operatedBy, 'issued by the operator:', presented.issuer === operator);
    }

    // When the operator stops running the agent, it revokes the credential,
    // and the agent can no longer prove it.
    await operatorsWallet.revokeCredential(credential);
    const after = await servicesWallet.verifyResponse(await agentsWallet.createResponse(challenge));
    log('After revoking, match:', after.match);
}
