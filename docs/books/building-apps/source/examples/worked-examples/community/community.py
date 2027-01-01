import asyncio
import secrets
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Awaitable, Callable, TypeVar

from keymaster import Keymaster

from book import Book, run

T = TypeVar("T")


# A community that admits members with a credential it issues. Members sign
# in with the credential, read the vault the community shares with them, and
# receive its announcements by dmail. Anyone else can sign in too, and reads
# nothing.
#
# The community runs on a wallet of its own, and names its identity in every
# challenge it creates and checks, so nothing depends on which identity the
# wallet has selected.
class Community:
    def __init__(self, keymaster: Keymaster, name: str, did: str, schema: str, members: str, vault_did: str) -> None:
        self.keymaster = keymaster
        self.name = name
        self.did = did
        self.schema = schema
        self.members = members
        self.vault_did = vault_did
        # Challenges not answered yet, each with when it expires and the
        # secret given to whoever asked for it; the expired ones are dropped
        # whenever a challenge is added.
        self.asked: dict[str, dict[str, Any]] = {}
        # Who each session token belongs to, until it expires. A request
        # carries only the token; the community looks up who it is.
        self.sessions: dict[str, dict[str, Any]] = {}
        # The credential issued to each member, which ending the membership
        # revokes.
        self.credentials: dict[str, str] = {}
        # Members whose expulsion is unfinished. Until it succeeds, a removed
        # member may still read what is shared, so sharing waits for it.
        self.leaving: set[str] = set()
        # Admitting, sharing and expelling take turns: each reads the vault
        # and writes a new version of it, and one must not write over
        # another's.
        self.turn = asyncio.Lock()

    @classmethod
    async def create(cls, keymaster: Keymaster, name: str) -> "Community":
        did = await keymaster.create_id(name)
        # The kind of credential the community issues.
        schema = await keymaster.create_schema({
            "$schema": "http://json-schema.org/draft-07/schema#",
            "type": "object",
            "properties": {"member": {"type": "string"}},
            "required": ["member"],
        }, {"controller": name})
        # A public list of members, and a vault only they and the community read.
        members = await keymaster.create_group(f"{name} members", {"controller": name})
        vault = await keymaster.create_vault({"controller": name})
        return cls(keymaster, name, did, schema, members, vault)

    async def in_turn(self, work: Callable[[], Awaitable[T]]) -> T:
        async with self.turn:
            return await work()

    # Admits a user: issues them a membership credential, which their wallet
    # accepts, adds them to the list and lets them read the vault. Each step
    # checks that the node accepted it. After a failure, calling admit again
    # continues from where it stopped, with the same credential.
    async def admit(self, user: str) -> str:
        async def work() -> str:
            if user in self.leaving:
                raise ValueError("an expulsion is unfinished: call expel again first")
            # One credential per member, so revoking it ends the membership.
            credential = self.credentials.get(user)
            if not credential:
                credential = await self.keymaster.issue_credential(
                    await self.keymaster.bind_credential(user, {"schema": self.schema, "claims": {"member": self.name}, "identity": self.name}),
                    {"controller": self.name},
                )
                self.credentials[user] = credential
            if not await self.keymaster.add_group_member(self.members, user):
                raise RuntimeError("could not add them to the list")
            if not await self.keymaster.add_vault_member(self.vault_did, user, self.name):
                raise RuntimeError("could not add them to the vault")
            return credential
        return await self.in_turn(work)

    # A challenge that asks for the community's membership credential. A
    # wallet answers it with or without one. It comes with a secret for
    # whoever asked for it, which a web app keeps in the browser as a cookie:
    # the response is an asset on the node, so anyone can read its DID, and
    # only the secret shows that the one signing in is the one who asked.
    async def challenge(self) -> dict[str, str]:
        expires = datetime.now(timezone.utc) + timedelta(hours=1)
        challenge = await self.keymaster.create_challenge(
            {"credentials": [{"schema": self.schema, "issuers": [self.did]}]},
            {"controller": self.name, "validUntil": expires.isoformat().replace("+00:00", "Z")},
        )
        now = time.time()
        for pending, asked in list(self.asked.items()):
            if asked["expires"] <= now:
                del self.asked[pending]
        secret = secrets.token_urlsafe(32)
        self.asked[challenge] = {"expires": expires.timestamp(), "secret": secret}
        return {"challenge": challenge, "secret": secret}

    # Signs in whoever answered a challenge of the community's, once, if the
    # request carries the secret given with it, and returns a session token
    # for them. A member is someone who presented the credential and is
    # still on the list; reads check the list again.
    async def sign_in(self, response: str, secret: str) -> dict[str, Any]:
        verified = await self.keymaster.verify_response(response, {"identity": self.name, "retries": 10})
        responder = verified.get("responder")
        pending = self.asked.get(verified["challenge"])
        if not responder or not pending or pending["expires"] <= time.time() or not secrets.compare_digest(pending["secret"], secret):
            raise ValueError("not an answer to a challenge of this community")
        del self.asked[verified["challenge"]]
        member = bool(verified["match"]) and await self.keymaster.test_group(self.members, responder)
        now = time.time()
        for token, session in list(self.sessions.items()):
            if session["expires"] <= now:
                del self.sessions[token]
        token = secrets.token_urlsafe(32)
        self.sessions[token] = {"did": responder, "expires": now + 24 * 60 * 60}
        return {"token": token, "did": responder, "member": member}

    async def share(self, name: str, text: str) -> None:
        async def work() -> None:
            if self.leaving:
                raise ValueError("an expulsion is unfinished: call expel again first")
            if not await self.keymaster.add_vault_item(self.vault_did, name, text.encode(), self.name):
                raise RuntimeError("could not share it")
        await self.in_turn(work)

    # What a signed-in user may read. The community checks the list at each
    # read, so ending a membership also ends the sessions already signed in;
    # the vault's encryption is what keeps everyone else out of the content.
    async def read(self, token: str, name: str) -> str:
        session = self.sessions.get(token)
        if not session or session["expires"] <= time.time() or not await self.keymaster.test_group(self.members, session["did"]):
            raise PermissionError("members only")
        item = await self.keymaster.get_vault_item(self.vault_did, name, None, self.name)
        return item.decode() if item else "no such item"

    # Sends a dmail to every member on the list. It reads the list in turn,
    # so it does not send to someone being expelled.
    async def announce(self, subject: str, body: str) -> None:
        async def work() -> None:
            members = (await self.keymaster.get_group(self.members))["members"]
            to = [member for member in members if member not in self.leaving]
            dmail = await self.keymaster.create_dmail({"to": to, "subject": subject, "body": body}, {"controller": self.name})
            await self.keymaster.send_dmail(dmail, {"identity": self.name})
        await self.in_turn(work)

    # Ends a membership. The community removes the member from the vault and
    # gives the vault a new key, which the member does not get, so they
    # cannot read what is shared afterwards. Then it takes them off the list
    # and revokes their credential. Each step checks that the node accepted
    # it; after a failure the expulsion is unfinished, sharing refuses, and
    # calling expel again repeats the steps, which are safe to repeat. The
    # credential is forgotten last, so a retry can still revoke it.
    async def expel(self, user: str) -> None:
        async def work() -> None:
            credential = self.credentials.get(user)
            if not credential:
                raise ValueError("not a member")
            self.leaving.add(user)
            if not await self.keymaster.remove_vault_member(self.vault_did, user):
                raise RuntimeError("could not remove them from the vault")
            if not await self.keymaster.rotate_vault_key(self.vault_did):
                raise RuntimeError("could not rotate the vault key")
            if not await self.keymaster.remove_group_member(self.members, user):
                raise RuntimeError("could not take them off the list")
            if not await self.keymaster.revoke_credential(credential):
                raise RuntimeError("could not revoke the credential")
            del self.credentials[user]
            self.leaving.discard(user)
        await self.in_turn(work)


async def refused(attempt: Awaitable[Any], success: str = "read it") -> str:
    try:
        await attempt
        return success
    except Exception as error:
        return f"refused ({error})"


async def community(book: Book) -> None:
    log = book.log
    club = await Community.create(book.keymaster, "Garden Club")
    await club.share("schedule.txt", "Seed swap on Saturday at ten.")

    alices_wallet = await book.new_keymaster()
    alice = await alices_wallet.create_id("Alice")
    bobs_wallet = await book.new_keymaster()
    bob = await bobs_wallet.create_id("Bob")

    # Alice joins: the community issues her credential and her wallet accepts it.
    credential = await club.admit(alice)
    log("Alice accepts her credential:", await alices_wallet.accept_credential(credential))

    # Each signs in by answering a challenge from their own wallet.
    async def sign_in(wallet: Keymaster) -> dict[str, Any]:
        asked = await club.challenge()
        return await club.sign_in(await wallet.create_response(asked["challenge"]), asked["secret"])

    alice_in = await sign_in(alices_wallet)
    bob_in = await sign_in(bobs_wallet)
    log("Alice signs in:", alice_in["did"] == alice, "member:", alice_in["member"])
    log("Bob signs in:", bob_in["did"] == bob, "member:", bob_in["member"])

    async def read(user: dict[str, Any], name: str = "schedule.txt") -> str:
        try:
            return await club.read(user["token"], name)
        except Exception as error:
            return f"refused ({error})"

    log("Alice reads:", await read(alice_in))
    log("Bob reads:", await read(bob_in))

    # Bob cannot get round the app by reading the vault from the node either.
    log("Bob reads the vault directly:", await refused(bobs_wallet.get_vault_item(club.vault_did, "schedule.txt")))

    # An answer is used once, and only with the secret given to whoever
    # asked for the challenge. Its DID is public on the node, so a stranger
    # who finds it can submit it, but not the secret.
    asked = await club.challenge()
    response = await alices_wallet.create_response(asked["challenge"])

    async def attempt(secret: str) -> str:
        try:
            await club.sign_in(response, secret)
            return "signed in"
        except Exception as error:
            return str(error)

    log("A stranger submits her answer:", await attempt("guessed"))
    await club.sign_in(response, asked["secret"])
    log("The same answer again:", await attempt(asked["secret"]))

    # Announcements go to the members by dmail.
    await club.announce("Seed swap", "Bring your spare seeds on Saturday.")
    for name, wallet in (("Alice", alices_wallet), ("Bob", bobs_wallet)):
        await wallet.refresh_notices()
        subjects = [item["message"]["subject"] for item in (await wallet.list_dmail()).values()]
        log(f"{name} received:", subjects)

    # When Alice leaves, her credential is revoked, so it no longer signs her
    # in as a member, and the session she already had reads nothing either.
    await club.expel(alice)
    after = await sign_in(alices_wallet)
    log("Alice after leaving, member:", after["member"])
    log("Alice reads in her old session:", await read(alice_in))

    # What the community shares now is encrypted to the vault's new key,
    # which her wallet does not have.
    await club.share("minutes.txt", "Next swap in March.")
    log("Alice reads the vault directly:", await refused(alices_wallet.get_vault_item(club.vault_did, "minutes.txt")))


run(community)
