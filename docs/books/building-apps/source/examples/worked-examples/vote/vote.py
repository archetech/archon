import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable

from keymaster import Keymaster

from book import Book, run


# A club's election: the club keeps its members in a group, and a vote is a
# poll whose voters are the members when it opens. The organiser, a member
# who runs the vote, creates the poll from their wallet, records the ballots
# members send them and publishes the result.
#
# The organiser's wallet is the vote's own: creating a poll, adding and
# removing voters, counting and publishing act as the wallet's current
# identity, which must be the organiser's.
class ClubVote:
    def __init__(self, keymaster: Keymaster, organiser: str, poll: str) -> None:
        self.keymaster = keymaster
        self.organiser = organiser
        self.poll = poll
        # Changes to the poll take turns: each reads the poll's vault and
        # writes a new version of it, and one must not write over another's.
        self.turn = asyncio.Lock()

    # Opens a vote for everyone in the members group at this moment. The
    # organiser is not added: a poll's owner is always one of its voters.
    @classmethod
    async def open(cls, keymaster: Keymaster, organiser: str, members: str, question: str, options: list[str], deadline: datetime) -> "ClubVote":
        me = (await keymaster.fetch_id_info(organiser))["did"]
        # The organiser votes too, so only a member may open the vote.
        group = await keymaster.get_group(members)
        if not group:
            raise ValueError(f"no group {members}")
        if me not in group["members"]:
            raise ValueError("only a member can open a vote")

        poll = await keymaster.create_poll({
            "version": 2,
            "name": "club-vote",
            "description": question,
            "options": options,
            "deadline": deadline.isoformat().replace("+00:00", "Z"),
        }, {"controller": organiser})

        for member in group["members"]:
            if member != me:
                await keymaster.add_poll_voter(poll, member)

        return cls(keymaster, organiser, poll)

    # Records a ballot a member sent. update_poll takes the ballot's voter
    # from the identity that created it, refuses a ballot that was ever
    # controlled by anyone else, from anyone who is not a voter, and any
    # ballot after the deadline, and counts the version it records. A second
    # ballot from the same voter replaces the first. update_poll records a
    # ballot in the poll the ballot names, so the vote first checks that it
    # is this poll.
    async def record(self, ballot: str) -> bool:
        async with self.turn:
            if (await self.keymaster.view_ballot(ballot))["poll"] != self.poll:
                raise ValueError("the ballot is for another poll")
            return await self.keymaster.update_poll(ballot, self.organiser)

    # A member who leaves the club before the vote closes. remove_poll_voter
    # also gives the poll a new key, so they cannot read ballots or results
    # added afterwards, and a ballot they cast no longer counts.
    async def leave(self, member: str) -> bool:
        async with self.turn:
            return await self.keymaster.remove_poll_voter(self.poll, member)

    # What the organiser can see at any time, before the deadline too.
    async def running(self) -> dict[str, Any]:
        return await self.keymaster.view_poll(self.poll)

    # Once the vote is final, at the deadline or when every voter and the
    # organiser have voted, writes the count into the poll for the voters,
    # without who voted how.
    async def publish(self) -> bool:
        async with self.turn:
            return await self.keymaster.publish_poll(self.poll)


# A member votes from their own wallet: the ballot is an asset of theirs,
# encrypted to the organiser and to them, and a notice tells the organiser
# where it is.
async def vote(wallet: Keymaster, poll: str, choice: int) -> str:
    ballot = await wallet.vote_poll(poll, choice)
    await wallet.send_ballot(ballot, poll)
    return ballot


async def refused(attempt: Awaitable[Any]) -> str:
    try:
        await attempt
        return "accepted"
    except Exception as error:
        return f"refused ({error})"


async def club_vote(book: Book) -> None:
    keymaster, log = book.keymaster, book.log
    organiser = "Erin"
    erin = await keymaster.create_id(organiser)
    members = await keymaster.create_group("Garden Club members", {"controller": organiser})

    people: dict[str, dict[str, Any]] = {"Erin": {"wallet": keymaster, "did": erin}}
    for name in ("Alice", "Bob", "Carol", "Mallory"):
        wallet = await book.new_keymaster()
        people[name] = {"wallet": wallet, "did": await wallet.create_id(name)}
    for name in ("Erin", "Alice", "Bob", "Carol"):
        await keymaster.add_group_member(members, people[name]["did"])

    deadline = datetime.now(timezone.utc) + timedelta(days=7)
    election = await ClubVote.open(keymaster, organiser, members, "Who should chair the club next year?", ["Alice", "Bob"], deadline)

    await election.record(await vote(people["Alice"]["wallet"], election.poll, 1))
    await election.record(await vote(people["Bob"]["wallet"], election.poll, 2))
    await election.record(await vote(people["Carol"]["wallet"], election.poll, 2))
    # Carol changes her mind; her second ballot replaces the first.
    await election.record(await vote(people["Carol"]["wallet"], election.poll, 1))

    # Mallory is not a member: her wallet cannot even read the poll.
    log("Mallory votes:", await refused(vote(people["Mallory"]["wallet"], election.poll, 2)))

    # The organiser sees every ballot with its voter while the vote is open.
    def name_of(did: str) -> str:
        return next((name for name, person in people.items() if person["did"] == did), did)

    running = await election.running()
    log("Erin sees, before she has voted:", [f"{name_of(b['voter'])} for {b['option']}" for b in running["results"]["ballots"]])
    log("Votes:", running["results"]["votes"], "final:", running["results"]["final"])

    # Erin votes too, which makes the vote final before its deadline.
    await election.record(await vote(keymaster, election.poll, 1))
    running = await election.running()
    log("After Erin votes, final:", running["results"]["final"])

    await election.publish()
    alices = await people["Alice"]["wallet"].view_poll(election.poll)
    log("Alice reads the result:", ", ".join(f"{entry['option']}: {entry['count']}" for entry in alices["results"]["tally"]))
    log("Alice reads who voted how:", "ballots" in alices["results"])


run(club_vote)
