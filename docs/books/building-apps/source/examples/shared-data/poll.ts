import type { Book } from '../../../../lib/book.js';

// A poll with three voters. The poll is a vault whose members are its voters.
export default async function poll({ keymaster, newKeymaster, log }: Book) {
    const owner = keymaster;
    await owner.createId('Garden Club');

    const voters = [];
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        voters.push({ name, wallet, did: await wallet.createId(name) });
    }

    const deadline = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const pollDid = await owner.createPoll({
        version: 2,
        name: 'plot-assignment',
        description: 'Which plot should the new beds go in?',
        options: ['north', 'south'],
        deadline,
    });
    for (const voter of voters) {
        await owner.addPollVoter(pollDid, voter.did);
    }

    // Each voter's ballot is an asset of the voter's, encrypted to the owner
    // and the voter. sendBallot sends the owner a notice naming it; the
    // owner's wallet records it with updatePoll.
    const votes = [1, 2, 1];
    const ballots = [];
    for (const [index, voter] of voters.entries()) {
        const ballot = await voter.wallet.votePoll(pollDid, votes[index]);
        await voter.wallet.sendBallot(ballot, pollDid);
        ballots.push(ballot);
        await owner.updatePoll(ballot);
    }

    // The owner counts. The owner is eligible too and has not voted, so the
    // poll is not final before its deadline.
    let view = await owner.viewPoll(pollDid);
    log('Tally:', view.results!.tally);
    log('Votes:', view.results!.votes, 'final:', view.results!.final);

    await owner.updatePoll(await owner.votePoll(pollDid, 0));
    view = await owner.viewPoll(pollDid);
    log('After the owner spoils a ballot, final:', view.results!.final);

    // Publishing writes the results into the vault for the voters. Without
    // `reveal`, they leave out who voted how.
    await owner.publishPoll(pollDid);
    const alices = await voters[0].wallet.viewPoll(pollDid);
    log('Alice sees the tally:', alices.results!.tally.map(entry => `${entry.option}: ${entry.count}`).join(', '));
    log('Alice sees who voted how:', alices.results!.ballots !== undefined);

    // A voter cannot read another voter's ballot.
    const bobsBallot = await voters[0].wallet.viewBallot(ballots[1]);
    log("Alice reads Bob's vote:", bobsBallot.vote !== undefined);
}
