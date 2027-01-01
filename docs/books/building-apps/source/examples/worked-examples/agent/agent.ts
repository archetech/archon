import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';
import { fund, startApi } from '../paid-api/paid-api.js';

// An AI agent that pays for an API in ecash from a wallet of its own, within
// a budget its owner set. The owner states in a credential that it stands
// behind the agent, and the API serves only agents that present one.
export class PayingAgent {
    private spent = 0;
    // What the agent paid, as the agent records it.
    readonly spends: { for: string, amount: number }[] = [];

    constructor(
        private readonly wallet: Keymaster,
        private readonly budget: number,
        private readonly perCall: number,
    ) {}

    // Pays a Cashu payment request if it fits the budget, and returns the
    // token to hand to whoever asked.
    async pay(request: string, purpose: string): Promise<string> {
        const { amount } = await this.wallet.decodeCashuRequest(request);
        if (amount > this.perCall) {
            throw new Error(`asks for ${amount} sats, more than ${this.perCall} a call`);
        }
        if (this.spent + amount > this.budget) {
            throw new Error(`over budget: spent ${this.spent} of ${this.budget}`);
        }
        // Claimed before anything is awaited, so two payments made at once
        // cannot both fit in what is left of the budget.
        // A payment that fails stays counted: the wallet can fail after it
        // has set the ecash aside, and until it is reclaimed that ecash is
        // not the agent's to spend.
        this.spent += amount;
        const paid = await this.wallet.payCashuRequest(request, { max: amount });
        this.spends.push({ for: purpose, amount });
        return paid.token;
    }
}

export default async function payingAgent({ keymaster, newKeymaster, log }: Book) {
    // The owner, a person or an organization with a wallet of its own.
    const ownersWallet = keymaster;
    const owner = await ownersWallet.createId('Example Labs');
    await ownersWallet.addCashu();

    // The agent's identity and ecash are in the agent's own wallet.
    const agentsWallet = await newKeymaster();
    const agent = await agentsWallet.createId('Shopping agent');
    await agentsWallet.addCashu();

    // The owner says, in a credential to the agent's DID, that it operates
    // the agent.
    const schema = await ownersWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { operatedBy: { type: 'string' } },
        required: ['operatedBy'],
    });
    const credential = await ownersWallet.issueCredential(
        await ownersWallet.bindCredential(agent, { schema, claims: { operatedBy: 'Example Labs' } }),
    );
    await agentsWallet.acceptCredential(credential);

    // The paid API of this chapter, serving only agents whose operator is
    // Example Labs.
    const api = await startApi(await newKeymaster(), [{ schema, issuers: [owner] }]);
    try {
        const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(`${api.base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });
        const signIn = async () => {
            const { challenge, secret } = await (await fetch(`${api.base}/challenge`)).json();
            return post('/session', { response: await agentsWallet.createResponse(challenge), secret });
        };

        // The owner gives the agent 12 sats, the most it may lose to the agent,
        // and sets a budget of 10 sats, at most 5 a call, in the agent's
        // configuration.
        await fund(ownersWallet, 12);
        const funding = await ownersWallet.sendCashu(12);
        log('Funded:', (await agentsWallet.receiveCashu(funding.token)).amount);
        const shopper = new PayingAgent(agentsWallet, 10, 5);

        // The agent signs in, presenting the owner's credential.
        const { token } = await (await signIn()).json();
        const auth = { authorization: `Bearer ${token}` };

        // It buys forecasts until its budget stops it.
        for (const place of ['Lisbon', 'Porto', 'Faro']) {
            const asked = await post('/forecast', { place }, auth);
            const { request } = await asked.json();
            try {
                const paid = await post('/forecast', { place }, { ...auth, 'x-cashu': await shopper.pay(request, `forecast for ${place}`) });
                log(`Forecast for ${place}:`, paid.status);
            }
            catch (error) {
                log(`Forecast for ${place}: not bought,`, (error as Error).message);
            }
        }

        // What the owner can read afterwards: the agent's own record, and what
        // is left in its wallet.
        log('The agent\'s record:', shopper.spends);
        log('Left in its wallet:', (await agentsWallet.getCashuBalance()).spendable);

        // The owner stops the agent: it revokes the credential, so the API no
        // longer signs the agent in, and the agent sends back what is left.
        await ownersWallet.revokeCredential(credential);
        log('Signing in after the revocation:', (await signIn()).status);
        const left = await agentsWallet.sendCashu((await agentsWallet.getCashuBalance()).spendable);
        log('Returned to the owner:', (await ownersWallet.receiveCashu(left.token)).amount);
    }
    finally {
        api.close();
    }
}
