import Gatekeeper from '@didcid/gatekeeper';
import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';
import { ExpectedExceptionError } from '@didcid/common/errors';
import MemoryClient from '@didcid/ipfs/memory';
import { jest } from '@jest/globals';

let ipfs: MemoryClient;
let gatekeeper: Gatekeeper;
let ownerWallet: WalletJsonMemory;
let voterWallet: WalletJsonMemory;
let outsiderWallet: WalletJsonMemory;
let cipher: CipherNode;
let owner: Keymaster;
let voter: Keymaster;
let outsider: Keymaster;

beforeAll(async () => {
    ipfs = new MemoryClient();
    await ipfs.start();
});

afterAll(async () => {
    if (ipfs) {
        await ipfs.stop();
    }
});

beforeEach(async () => {
    const db = new DbJsonMemory('test');
    gatekeeper = new Gatekeeper({ db, ipfs, registries: ['local', 'hyperswarm', 'BTC:signet'] });
    cipher = new CipherNode();
    ownerWallet = new WalletJsonMemory();
    voterWallet = new WalletJsonMemory();
    outsiderWallet = new WalletJsonMemory();
    owner = new Keymaster({ gatekeeper, wallet: ownerWallet, cipher, passphrase: 'owner' });
    await owner.loadOrCreateWallet();
    voter = new Keymaster({ gatekeeper, wallet: voterWallet, cipher, passphrase: 'voter' });
    await voter.loadOrCreateWallet();
    outsider = new Keymaster({ gatekeeper, wallet: outsiderWallet, cipher, passphrase: 'outsider' });
    await outsider.loadOrCreateWallet();
});

describe('pollTemplate', () => {
    it('should return a poll template', async () => {
        const template = await owner.pollTemplate();

        const expectedTemplate = {
            version: 2,
            name: 'poll-name',
            description: 'What is this poll about?',
            options: ['yes', 'no', 'abstain'],
            deadline: expect.any(String),
        };

        expect(template).toStrictEqual(expectedTemplate);
    });
});

describe('createPoll', () => {
    it('should create a poll from a valid template', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();

        const pollDid = await owner.createPoll(template);
        const config = await owner.getPoll(pollDid);

        expect(config).toStrictEqual(template);
    });

    it('should not create a poll from an invalid template', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();

        try {
            const poll = JSON.parse(JSON.stringify(template));
            poll.version = 0;
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.version');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            delete poll.name;
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.name');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            delete poll.description;
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.description');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            delete poll.options;
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.options');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            poll.options = ['one option'];
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.options');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            poll.options = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.options');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            poll.options = "not a list";
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.options');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            delete poll.deadline;
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.deadline');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            poll.deadline = "not a date";
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.deadline');
        }

        try {
            const poll = JSON.parse(JSON.stringify(template));
            const now = new Date();
            const lastWeek = new Date();
            lastWeek.setDate(now.getDate() - 7);
            poll.deadline = lastWeek.toISOString();
            await owner.createPoll(poll);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll.deadline');
        }
    });
});

describe('testPoll', () => {
    it('should return true only for a poll DID', async () => {
        const agentDid = await owner.createId('Bob');
        const template = await owner.pollTemplate();

        const pollDid = await owner.createPoll(template);
        let isPoll = await owner.testPoll(pollDid);
        expect(isPoll).toBe(true);

        isPoll = await owner.testPoll(agentDid);
        expect(isPoll).toBe(false);

        // @ts-expect-error Testing invalid usage, missing arg
        isPoll = await owner.testPoll();
        expect(isPoll).toBe(false);

        // @ts-expect-error Testing invalid usage, missing arg
        isPoll = await owner.testPoll(100);
        expect(isPoll).toBe(false);

        isPoll = await owner.testPoll('did:cid:mock');
        expect(isPoll).toBe(false);
    });
});

describe('listPolls', () => {
    it('should return list of polls', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();

        const poll1 = await owner.createPoll(template);
        const poll2 = await owner.createPoll(template);
        const poll3 = await owner.createPoll(template);
        const schema1 = await owner.createSchema();

        const polls = await owner.listPolls();

        expect(polls.includes(poll1)).toBe(true);
        expect(polls.includes(poll2)).toBe(true);
        expect(polls.includes(poll3)).toBe(true);
        expect(polls.includes(schema1)).toBe(false);
    });
});

describe('getPoll', () => {
    it('should return the specified poll config', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();

        const pollDid = await owner.createPoll(template);
        const config = await owner.getPoll(pollDid);

        expect(config).toStrictEqual(template);
    });

    it('should return null if non-poll DID specified', async () => {
        const agentDID = await owner.createId('Bob');
        const config = await owner.getPoll(agentDID);

        expect(config).toBe(null);
    });

    it('should return null for a plain vault without poll config', async () => {
        await owner.createId('Bob');
        const vaultDid = await owner.createVault();
        const config = await owner.getPoll(vaultDid);

        expect(config).toBe(null);
    });

    it('should return null if no poll DID specified', async () => {
        // @ts-expect-error Testing invalid usage, missing arg
        const config = await owner.getPoll();
        expect(config).toBe(null);
    });
});

describe('addPollVoter', () => {
    it('should add a voter to the poll', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ok = await owner.addPollVoter(pollDid, aliceDid);
        expect(ok).toBe(true);

        const members = await owner.listPollVoters(pollDid);
        expect(members[aliceDid]).toBeDefined();
    });

    it('should throw on invalid poll id', async () => {
        const bobDid = await owner.createId('Bob');

        try {
            await owner.addPollVoter(bobDid, bobDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });
});

describe('removePollVoter', () => {
    it('should remove a voter from the poll', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        await owner.addPollVoter(pollDid, aliceDid);
        const ok = await owner.removePollVoter(pollDid, aliceDid);
        expect(ok).toBe(true);

        const members = await owner.listPollVoters(pollDid);
        expect(members[aliceDid]).toBeUndefined();
    });

    it('should keep counting votes after a voter is removed', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const carolDid = await outsider.createId('Carol');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        await owner.addPollVoter(pollDid, aliceDid);
        await owner.addPollVoter(pollDid, carolDid);
        await owner.updatePoll(await voter.votePoll(pollDid, 1));
        await owner.updatePoll(await outsider.votePoll(pollDid, 2));

        await owner.removePollVoter(pollDid, aliceDid);

        const view = await outsider.viewPoll(pollDid);
        expect(view.isEligible).toBe(true);
        expect(view.hasVoted).toBe(true);

        await owner.updatePoll(await outsider.votePoll(pollDid, 1));
        await owner.updatePoll(await owner.votePoll(pollDid, 3));

        const ownerView = await owner.viewPoll(pollDid);
        expect(ownerView.ballots).toHaveLength(3);
        await expect(voter.viewPoll(pollDid)).rejects.toThrow('Invalid parameter: pollId');
    });

    it('should not count the ballot of a removed voter', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const carolDid = await outsider.createId('Carol');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        await owner.addPollVoter(pollDid, aliceDid);
        await owner.addPollVoter(pollDid, carolDid);
        await owner.updatePoll(await voter.votePoll(pollDid, 1));
        await owner.updatePoll(await outsider.votePoll(pollDid, 2));
        await owner.removePollVoter(pollDid, aliceDid);

        const before = (await owner.viewPoll(pollDid)).results!;
        expect(before.votes).toStrictEqual({ eligible: 2, received: 1, pending: 1 });
        expect(before.final).toBe(false);
        expect(before.tally[1].count).toBe(0);
        expect(before.ballots!.map(b => b.voter)).toStrictEqual([carolDid]);

        await owner.updatePoll(await owner.votePoll(pollDid, 3));

        const after = (await owner.viewPoll(pollDid)).results!;
        expect(after.votes).toStrictEqual({ eligible: 2, received: 2, pending: 0 });
        expect(after.final).toBe(true);
    });

    it('should throw on invalid poll id', async () => {
        const bobDid = await owner.createId('Bob');

        try {
            await owner.removePollVoter(bobDid, bobDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });
});

describe('listPollVoters', () => {
    it('should list all poll voters', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        await owner.addPollVoter(pollDid, aliceDid);
        const members = await owner.listPollVoters(pollDid);

        expect(Object.keys(members)).toContain(aliceDid);
    });

    it('should return empty voters for a new poll', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const members = await owner.listPollVoters(pollDid);
        expect(Object.keys(members).length).toBe(0);
    });

    it('should throw on invalid poll id', async () => {
        const bobDid = await owner.createId('Bob');

        try {
            await owner.listPollVoters(bobDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });
});

describe('viewPoll', () => {
    it('should return a valid view for the owner', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const view = await owner.viewPoll(pollDid);

        expect(view.deadline).toBe(template.deadline);
        expect(view.description).toBe(template.description);
        expect(view.options).toStrictEqual(template.options);
        expect(view.hasVoted).toBe(false);
        expect(view.isEligible).toBe(true);
        expect(view.isOwner).toBe(true);
        expect(view.voteExpired).toBe(false);
        expect(view.results!.ballots).toStrictEqual([]);
        expect(view.results!.tally.length).toBe(4);
        expect(view.results!.votes!.eligible).toBe(1);
        expect(view.results!.votes!.pending).toBe(1);
        expect(view.results!.votes!.received).toBe(0);
        expect(view.results!.final).toBe(false);
    });

    it('should show voter as eligible when added as voter', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const view = await voter.viewPoll(pollDid);

        expect(view.isEligible).toBe(true);
        expect(view.isOwner).toBe(false);
        expect(view.hasVoted).toBe(false);
    });

    it('should show published results to an eligible voter', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ownerBallot = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ownerBallot);
        const voterBallot = await voter.votePoll(pollDid, 2);
        await owner.updatePoll(voterBallot);
        await owner.publishPoll(pollDid);

        const view = await voter.viewPoll(pollDid);

        expect(view.isEligible).toBe(true);
        expect(view.hasVoted).toBe(true);
        expect(view.results!.final).toBe(true);
        expect(view.results!.votes!.received).toBe(2);
        expect(view.results!.tally[1].count).toBe(1);
        expect(view.results!.tally[2].count).toBe(1);
    });

    it('should throw when non-voter tries to view poll', async () => {
        await owner.createId('Bob');
        await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await voter.viewPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });

    it('should mark a voter ineligible if membership lookup fails', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        jest.spyOn(voter, 'getPoll').mockResolvedValue(template);
        jest.spyOn(voter, 'getVault').mockRejectedValue(new Error('boom'));

        const view = await voter.viewPoll(pollDid);

        expect(view.isEligible).toBe(false);
        expect(view.hasVoted).toBe(false);
    });

    it('should throw on invalid poll id', async () => {
        const did = await owner.createId('Bob');

        try {
            await owner.viewPoll(did);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });
});

describe('votePoll', () => {
    it('should return a valid ballot for the owner', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 1);
        const ballot = await owner.decryptJSON(ballotDid);

        expect(ballot).toStrictEqual({
            poll: pollDid,
            vote: 1,
        });
    });

    it('should return a valid ballot for a poll voter', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 2);

        // The ballot is encrypted for the owner, so voter cannot decrypt it
        // but we can verify it was created
        expect(ballotDid).toBeDefined();
    });

    it('should allow a spoiled ballot with vote 0', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 0);
        const ballot = await owner.decryptJSON(ballotDid);

        expect(ballot).toStrictEqual({
            poll: pollDid,
            vote: 0,
        });
    });

    it('should not return a ballot for an invalid vote', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await owner.votePoll(pollDid, 5);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: vote');
        }
    });

    it('should throw when the poll owner is missing', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        const resolveDID = owner.resolveDID.bind(owner);
        jest.spyOn(owner, 'getPoll').mockResolvedValue(template);

        jest.spyOn(owner, 'resolveDID').mockImplementation(async (id) => {
            const doc = await resolveDID(id);
            if (id === pollDid) {
                return {
                    ...doc,
                    didDocument: {
                        ...doc.didDocument,
                        controller: undefined,
                    },
                };
            }
            return doc;
        });

        try {
            await owner.votePoll(pollDid, 1);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Keymaster: owner missing from poll');
        }
    });

    it('should not return a ballot for an expired poll', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        const expired = { ...template, deadline: new Date(Date.now() - 60_000).toISOString() };
        await owner.addVaultItem(pollDid, 'poll', Buffer.from(JSON.stringify(expired), 'utf-8'));

        try {
            await owner.votePoll(pollDid, 1);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll has expired');
        }
    });

    it('should not return a ballot for an ineligible voter', async () => {
        await owner.createId('Bob');
        await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await voter.votePoll(pollDid, 1);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });

    it('should throw on an invalid poll id', async () => {
        const did = await owner.createId('Bob');

        try {
            await owner.votePoll(did, 1);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });
});

describe('sendBallot', () => {
    it('should send a poll notice to eligible voters', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const noticeDid = await owner.sendPoll(pollDid);
        expect(noticeDid).toBeDefined();
    });

    it('should throw when a poll has no voters to notify', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await owner.sendPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Keymaster: No poll voters found');
        }
    });

    it('should throw when sending a non-poll notice', async () => {
        const did = await owner.createId('Bob');

        try {
            await owner.sendPoll(did);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: pollId');
        }
    });

    it('should send a ballot notice to the poll owner', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 1);
        const noticeDid = await voter.sendBallot(ballotDid, pollDid);

        expect(noticeDid).toBeDefined();
    });

    it('should throw on invalid poll', async () => {
        const did = await owner.createId('Bob');

        try {
            await owner.sendBallot('fakeBallot', did);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error).not.toBeInstanceOf(ExpectedExceptionError);
            expect(error.message).toBe('Invalid parameter: pollId is not a valid poll');
        }
    });

    it('should throw when the poll owner cannot be resolved', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);
        const ballotDid = await voter.votePoll(pollDid, 1);
        const resolveDID = voter.resolveDID.bind(voter);
        jest.spyOn(voter, 'getPoll').mockResolvedValue(template);

        jest.spyOn(voter, 'resolveDID').mockImplementation(async (id) => {
            const doc = await resolveDID(id);
            if (id === pollDid) {
                return {
                    ...doc,
                    didDocument: {
                        ...doc.didDocument,
                        controller: undefined,
                    },
                };
            }
            return doc;
        });

        try {
            await voter.sendBallot(ballotDid, pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Keymaster: poll owner not found');
        }
    });
});

describe('viewBallot', () => {
    it('should return ballot details for the poll owner', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 2);
        const result = await owner.viewBallot(ballotDid);

        expect(result.poll).toBe(pollDid);
        expect(result.voter).toBe(aliceDid);
        expect(result.vote).toBe(2);
        expect(result.option).toBe('no');
    });

    it('should allow voter to view their own ballot', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 1);

        const result = await voter.viewBallot(ballotDid);

        expect(result.voter).toBe(aliceDid);
        expect(result.poll).toBe(pollDid);
        expect(result.vote).toBe(1);
        expect(result.option).toBe('yes');
    });

    it('should label spoiled ballots correctly', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 0);
        const result = await owner.viewBallot(ballotDid);

        expect(result.vote).toBe(0);
        expect(result.option).toBe('spoil');
    });
});

describe('updatePoll', () => {
    it('should update poll with valid ballot from owner', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 1);
        const ok = await owner.updatePoll(ballotDid);

        expect(ok).toBe(true);
    });

    it('should update poll with ballot from a poll voter', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 2);
        const ok = await owner.updatePoll(ballotDid);

        expect(ok).toBe(true);
    });

    it('should reject non-ballots', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await owner.updatePoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: ballot');
        }
    });

    it('should throw on invalid ballot id', async () => {
        const bob = await owner.createId('Bob');
        const mockJson = { key: "value" };
        const did = await owner.encryptJSON(mockJson, bob);

        try {
            await owner.updatePoll(did);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: ballot');
        }
    });

    it('should throw on invalid poll id in ballot', async () => {
        const bob = await owner.createId('Bob');
        const ballot = { poll: bob, vote: 1 };
        const did = await owner.encryptJSON(ballot, bob);

        try {
            await owner.updatePoll(did);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toContain('Cannot find poll related to ballot');
        }
    });

    it('should throw when non-owner tries to update a poll', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await voter.votePoll(pollDid, 2);

        try {
            await voter.updatePoll(ballotDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: only owner can update a poll');
        }
    });

    it('should throw when ballot voter is not a poll member', async () => {
        await owner.createId('Bob');
        const malloryDid = await outsider.createId('Mallory');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, malloryDid);
        const ballotDid = await outsider.votePoll(pollDid, 1);
        await owner.removePollVoter(pollDid, malloryDid);

        try {
            await owner.updatePoll(ballotDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: voter is not a poll member');
        }
    });

    it('should throw when poll has expired before update', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);
        const ballotDid = await voter.votePoll(pollDid, 1);

        const expired = (await owner.getPoll(pollDid))!;
        expired.deadline = new Date(Date.now() - 60_000).toISOString();
        await owner.addVaultItem(pollDid, 'poll', Buffer.from(JSON.stringify(expired), 'utf-8'));

        try {
            await owner.updatePoll(ballotDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll has expired');
        }
    });

    it('should throw when ballot vote exceeds available options', async () => {
        const bob = await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        const ballotDid = await owner.encryptJSON({ poll: pollDid, vote: 99 }, bob);

        try {
            await owner.updatePoll(ballotDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: ballot.vote');
        }
    });
});

describe('publishPoll', () => {
    it('should publish results to poll', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ballotDid);
        const ok = await owner.publishPoll(pollDid);

        expect(ok).toBe(true);

        const view = await owner.viewPoll(pollDid);
        expect(view.results!.final).toBe(true);
        expect(view.results!.votes!.eligible).toBe(1);
        expect(view.results!.votes!.pending).toBe(0);
        expect(view.results!.votes!.received).toBe(1);
        expect(view.results!.tally.length).toBe(4);
        expect(view.results!.tally[0]).toStrictEqual({
            vote: 0,
            option: 'spoil',
            count: 0,
        });
        expect(view.results!.tally[1]).toStrictEqual({
            vote: 1,
            option: 'yes',
            count: 1,
        });
        expect(view.results!.tally[2]).toStrictEqual({
            vote: 2,
            option: 'no',
            count: 0,
        });
        expect(view.results!.tally[3]).toStrictEqual({
            vote: 3,
            option: 'abstain',
            count: 0,
        });
    });

    it('should reveal ballots when requested', async () => {
        const bobDid = await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ballotDid);
        const ok = await owner.publishPoll(pollDid, { reveal: true });

        expect(ok).toBe(true);

        const view = await owner.viewPoll(pollDid);
        expect(view.results!.ballots!.length).toBe(1);
        expect(view.results!.ballots![0]).toStrictEqual({
            voter: bobDid,
            vote: 1,
            option: 'yes',
            received: expect.any(String),
        });
    });

    it('should publish results with multiple voters', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const bobBallot = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(bobBallot);

        const aliceBallot = await voter.votePoll(pollDid, 2);
        await owner.updatePoll(aliceBallot);

        const ok = await owner.publishPoll(pollDid);
        expect(ok).toBe(true);

        const view = await owner.viewPoll(pollDid);
        expect(view.results!.final).toBe(true);
        expect(view.results!.votes!.eligible).toBe(2);
        expect(view.results!.votes!.received).toBe(2);
        expect(view.results!.votes!.pending).toBe(0);
        expect(view.results!.tally[1].count).toBe(1); // yes
        expect(view.results!.tally[2].count).toBe(1); // no
    });

    it('should throw when non-owner tries to publish a poll', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        try {
            await voter.publishPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: only owner can publish a poll');
        }
    });

    it('should throw when poll is not final', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        try {
            await owner.publishPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe('Invalid parameter: poll not final');
        }
    });

    it('should throw when poll config cannot be loaded', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        const getPoll = owner.getPoll.bind(owner);

        jest.spyOn(owner, 'getPoll').mockImplementation(async (id) => {
            if (id === pollDid) {
                return null;
            }
            return getPoll(id);
        });

        try {
            await owner.publishPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(`Invalid parameter: ${pollDid}`);
        }
    });
});

describe('unpublishPoll', () => {
    it('should remove results from poll', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);

        const ballotDid = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ballotDid);
        await owner.publishPoll(pollDid);
        const ok = await owner.unpublishPoll(pollDid);

        expect(ok).toBe(true);
    });

    it('should throw when non-owner tries to unpublish poll', async () => {
        await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);

        const ballotDid = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ballotDid);

        const aliceBallot = await voter.votePoll(pollDid, 2);
        await owner.updatePoll(aliceBallot);

        await owner.publishPoll(pollDid);

        try {
            await voter.unpublishPoll(pollDid);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe(`Invalid parameter: ${pollDid}`);
        }
    });

    it('should throw when poll config cannot be loaded during unpublish', async () => {
        await owner.createId('Bob');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        const ballotDid = await owner.votePoll(pollDid, 1);
        await owner.updatePoll(ballotDid);
        await owner.publishPoll(pollDid);
        const getPoll = owner.getPoll.bind(owner);

        jest.spyOn(owner, 'getPoll').mockImplementation(async (id) => {
            if (id === pollDid) {
                return null;
            }
            return getPoll(id);
        });

        try {
            await owner.unpublishPoll(pollDid);
            throw new ExpectedExceptionError();
        }
        catch (error: any) {
            expect(error.message).toBe(`Invalid parameter: ${pollDid}`);
        }
    });
});

describe('who cast a ballot, and which version counts', () => {
    async function pollWithAlice() {
        const bobDid = await owner.createId('Bob');
        const aliceDid = await voter.createId('Alice');
        const template = await owner.pollTemplate();
        const pollDid = await owner.createPoll(template);
        await owner.addPollVoter(pollDid, aliceDid);
        return { bobDid, aliceDid, pollDid, template };
    }

    function tallyOf(view: any): number[] {
        return view.results.tally.map((entry: any) => entry.count);
    }

    it('refuses a ballot that another identity wrote and transferred to a voter', async () => {
        const { bobDid, aliceDid, pollDid } = await pollWithAlice();
        await owner.updatePoll(await voter.votePoll(pollDid, 1));

        await outsider.createId('Mallory');
        const forged = await outsider.encryptJSON({ poll: pollDid, vote: 2 }, bobDid);
        await outsider.transferAsset(forged, aliceDid);

        await expect(owner.updatePoll(forged)).rejects.toThrow('Invalid parameter: ballot');
        expect(tallyOf(await owner.viewPoll(pollDid))).toStrictEqual([0, 1, 0, 0]);
        expect((await owner.viewBallot(forged)).voter).toBeUndefined();
    });

    it('refuses a ballot whose controller changed and changed back', async () => {
        const { pollDid } = await pollWithAlice();
        const mallory = await outsider.createId('Mallory');
        const ballot = await voter.votePoll(pollDid, 1);
        await voter.transferAsset(ballot, mallory);
        const aliceDid = (await voter.resolveDID('Alice')).didDocument!.id!;
        await outsider.transferAsset(ballot, aliceDid);

        await expect(owner.updatePoll(ballot)).rejects.toThrow('Invalid parameter: ballot');
    });

    it('counts the version recorded, not a later change to the ballot', async () => {
        const { bobDid, pollDid } = await pollWithAlice();
        const ballot = await voter.votePoll(pollDid, 1);
        await owner.updatePoll(ballot);

        const changed = await voter.resolveDID(await voter.encryptJSON({ poll: pollDid, vote: 2 }, bobDid));
        const doc = await voter.resolveDID(ballot);
        await voter.updateDID(ballot, { ...doc, didDocumentData: changed.didDocumentData });
        expect((await owner.viewBallot(ballot)).vote).toBe(2);

        expect(tallyOf(await owner.viewPoll(pollDid))).toStrictEqual([0, 1, 0, 0]);
    });

    it('keeps counting a ballot its voter deleted after it was recorded', async () => {
        const { pollDid } = await pollWithAlice();
        const ballot = await voter.votePoll(pollDid, 3);
        await owner.updatePoll(ballot);
        await voter.revokeDID(ballot);

        expect(tallyOf(await owner.viewPoll(pollDid))).toStrictEqual([0, 0, 0, 1]);
    });

    it('refuses a deleted ballot', async () => {
        const { pollDid } = await pollWithAlice();
        const ballot = await voter.votePoll(pollDid, 1);
        await voter.revokeDID(ballot);

        await expect(owner.updatePoll(ballot)).rejects.toThrow('Invalid parameter: ballot');
    });

    it('records a new ballot when a voter votes again', async () => {
        const { pollDid } = await pollWithAlice();
        await owner.updatePoll(await voter.votePoll(pollDid, 1));
        await owner.updatePoll(await voter.votePoll(pollDid, 2));

        expect(tallyOf(await owner.viewPoll(pollDid))).toStrictEqual([0, 0, 1, 0]);
    });

    it('counts a ballot recorded before versions were stored at its current version', async () => {
        const { aliceDid, pollDid } = await pollWithAlice();
        const ballot = await voter.votePoll(pollDid, 2);
        await owner.updatePoll(ballot);

        const items = await owner.listVaultItems(pollDid);
        const key = Object.keys(items).find(name => name !== 'poll' && name !== 'results')!;
        const stored = JSON.parse((await owner.getVaultItem(pollDid, key))!.toString('utf-8'));
        const { didDocumentMetadata } = await owner.resolveDID(ballot);
        expect(stored).toStrictEqual({ ballot, versionId: didDocumentMetadata!.versionId });
        await owner.addVaultItem(pollDid, key, Buffer.from(ballot, 'utf-8'));

        const view = await owner.viewPoll(pollDid);
        expect(tallyOf(view)).toStrictEqual([0, 0, 1, 0]);
        expect(view.results!.ballots![0].voter).toBe(aliceDid);
    });

    it('leaves out a legacy ballot that can no longer be read', async () => {
        const { pollDid } = await pollWithAlice();
        const ballot = await voter.votePoll(pollDid, 2);
        await owner.updatePoll(ballot);

        const items = await owner.listVaultItems(pollDid);
        const key = Object.keys(items).find(name => name !== 'poll' && name !== 'results')!;
        await owner.addVaultItem(pollDid, key, Buffer.from(ballot, 'utf-8'));
        await voter.revokeDID(ballot);

        expect(tallyOf(await owner.viewPoll(pollDid))).toStrictEqual([0, 0, 0, 0]);
    });
});
