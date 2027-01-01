import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A club's election: the club keeps its members in a group, and a vote is a
// poll whose voters are the members when it opens. The organiser, a member
// who runs the vote, creates the poll from their wallet, records the ballots
// members send them and publishes the result.
//
// The organiser's wallet is the vote's own: creating a poll, adding and
// removing voters, counting and publishing act as the wallet's current
// identity, which must be the organiser's.
export class ClubVote {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly organiser: string,
        readonly poll: string,
    ) {}

    // Opens a vote for everyone in the members group at this moment. The
    // organiser is not added: a poll's owner is always one of its voters.
    static async open(keymaster: Keymaster, organiser: string, members: string, question: string, options: string[], deadline: Date): Promise<ClubVote> {
        const self = (await keymaster.fetchIdInfo(organiser)).did;
        // The organiser votes too, so only a member may open the vote.
        const group = await keymaster.getGroup(members);
        if (!group) {
            throw new Error(`no group ${members}`);
        }
        if (!group.members.includes(self)) {
            throw new Error('only a member can open a vote');
        }

        const poll = await keymaster.createPoll({
            version: 2,
            name: 'club-vote',
            description: question,
            options,
            deadline: deadline.toISOString(),
        }, { controller: organiser });

        for (const member of group.members) {
            if (member !== self) {
                await keymaster.addPollVoter(poll, member);
            }
        }

        return new ClubVote(keymaster, organiser, poll);
    }

    // Changes to the poll take turns: each reads the poll's vault and writes
    // a new version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Records a ballot a member sent. updatePoll takes the ballot's voter
    // from the identity that created it, refuses a ballot that was ever
    // controlled by anyone else, from anyone who is not a voter, and any
    // ballot after the deadline, and counts the version it records. A second
    // ballot from the same voter replaces the first.
    // updatePoll records a ballot in the poll the ballot names, so the vote
    // first checks that it is this poll.
    record(ballot: string): Promise<boolean> {
        return this.inTurn(async () => {
            if ((await this.keymaster.viewBallot(ballot)).poll !== this.poll) {
                throw new Error('the ballot is for another poll');
            }
            return this.keymaster.updatePoll(ballot, this.organiser);
        });
    }

    // A member who leaves the club before the vote closes. removePollVoter
    // also gives the poll a new key, so they cannot read ballots or results
    // added afterwards, and a ballot they cast no longer counts.
    leave(member: string): Promise<boolean> {
        return this.inTurn(() => this.keymaster.removePollVoter(this.poll, member));
    }

    // What the organiser can see at any time, before the deadline too.
    running() {
        return this.keymaster.viewPoll(this.poll);
    }

    // Once the vote is final, at the deadline or when every voter and the
    // organiser have voted, writes the count into the poll for the voters,
    // without who voted how.
    publish(): Promise<boolean> {
        return this.inTurn(() => this.keymaster.publishPoll(this.poll));
    }
}

// A member votes from their own wallet: the ballot is an asset of theirs,
// encrypted to the organiser and to them, and a notice tells the organiser
// where it is.
async function vote(wallet: Keymaster, poll: string, choice: number): Promise<string> {
    const ballot = await wallet.votePoll(poll, choice);
    await wallet.sendBallot(ballot, poll);
    return ballot;
}

const refused = (attempt: Promise<unknown>) => attempt.then(() => 'accepted', (error: Error) => `refused (${error.message})`);

export default async function clubVote({ keymaster, newKeymaster, log }: Book) {
    const organiser = 'Erin';
    const erin = await keymaster.createId(organiser);
    const members = await keymaster.createGroup('Garden Club members', { controller: organiser });

    const people = new Map<string, { wallet: Keymaster, did: string }>([['Erin', { wallet: keymaster, did: erin }]]);
    for (const name of ['Alice', 'Bob', 'Carol', 'Mallory']) {
        const wallet = await newKeymaster();
        people.set(name, { wallet, did: await wallet.createId(name) });
    }
    const person = (name: string) => people.get(name)!;
    for (const name of ['Erin', 'Alice', 'Bob', 'Carol']) {
        await keymaster.addGroupMember(members, person(name).did);
    }

    const deadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const election = await ClubVote.open(keymaster, organiser, members, 'Who should chair the club next year?', ['Alice', 'Bob'], deadline);

    await election.record(await vote(person('Alice').wallet, election.poll, 1));
    await election.record(await vote(person('Bob').wallet, election.poll, 2));
    await election.record(await vote(person('Carol').wallet, election.poll, 2));
    // Carol changes her mind; her second ballot replaces the first.
    await election.record(await vote(person('Carol').wallet, election.poll, 1));

    // Mallory is not a member: her wallet cannot even read the poll.
    log('Mallory votes:', await refused(vote(person('Mallory').wallet, election.poll, 2)));

    // The organiser sees every ballot with its voter while the vote is open.
    const name = (did: string) => [...people].find(([, p]) => p.did === did)?.[0] ?? did;
    let running = await election.running();
    log('Erin sees, before she has voted:', running.results!.ballots!.map(b => `${name(b.voter)} for ${b.option}`));
    log('Votes:', running.results!.votes, 'final:', running.results!.final);

    // Erin votes too, which makes the vote final before its deadline.
    await election.record(await vote(keymaster, election.poll, 1));
    running = await election.running();
    log('After Erin votes, final:', running.results!.final);

    await election.publish();
    const alices = await person('Alice').wallet.viewPoll(election.poll);
    log('Alice reads the result:', alices.results!.tally.map(entry => `${entry.option}: ${entry.count}`).join(', '));
    log('Alice reads who voted how:', alices.results!.ballots !== undefined);
}
