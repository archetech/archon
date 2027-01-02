# 13. Worked examples

*The examples in this book were checked against Archon 0.18.0.*

**At the end of this chapter** you have ten complete apps to start from, and an existing app that signs its users in through Herald without code of its own: a community that admits members with a credential, an API that charges in ecash for each call, a site that publishes on Memeplex for its users, a notary that proves a document existed by a given time, a provenance record that passes from hand to hand with an item, a folder of encrypted files shared with chosen identities, a vote that only a club's members can take part in, a messenger with one-to-one and group chats, an exchange that sells some items only to buyers who prove they are adults, an AI agent that pays for an API within its owner's budget, and Grafana.

**Needs:** chapters 5 to 10. The paid API and the paying agent need a node with a Cashu mint, such as the test stack the book's examples run against (see [Reading the examples](README.md#reading-the-examples)).

**Examples:** `community.ts` in `examples/worked-examples/community/`, `site.ts` in `examples/worked-examples/publishing/`, `notary.ts` in `examples/worked-examples/notary/`, `provenance.ts` in `examples/worked-examples/provenance/`, `file-sharing.ts` in `examples/worked-examples/file-sharing/`, `vote.ts` in `examples/worked-examples/vote/`, `messaging.ts` in `examples/worked-examples/messaging/` and `exchange.ts` in `examples/worked-examples/exchange/`, run in-process; `paid-api.ts` in `examples/worked-examples/paid-api/` and `agent.ts` in `examples/worked-examples/agent/`, run against the test stack. `community.py`, `notary.py` and `vote.py` are the community, the notary and the vote in Python, run against a node; the other apps use the same calls under their Python names, which the earlier chapters' Python examples show, except the paid API and the agent, whose server is an Express app, and the publishing site, which uses the TypeScript Memeplex client library. Each file holds the app and, as its default export, a run of it that checks what it does. Grafana needs no file: it is configured with settings, which `tests/books/grafana.test.ts` checks against Herald and against the settings Grafana 10.4 has.

Each app runs on a wallet of its own, so its current identity is its own. It still names that identity wherever Keymaster lets it, as `controller` when it creates an asset (a challenge, a credential, a vault, a dmail) and `identity` or the identity's name when it acts on one (checking an answer, binding a credential, a vault's items, sending dmail, receiving ecash), so that nothing changes if the app later shares a Keymaster service with other callers (chapter 12). Some calls still take no identity and act as the current one, such as `removeVaultMember` and `rotateVaultKey`, which the community uses to expel a member; an app that uses them on a shared service is exposed to another caller changing the current identity, which is why each app here has a wallet of its own.

## A credential-gated community

The community issues each member a credential (chapter 6), keeps a public list of members in a group and shares a vault with them (chapter 7), and sends them announcements by dmail (chapter 8). Members sign in by answering a challenge that asks for the credential (chapter 5). Anyone can answer it; only a member's answer matches, so a visitor signs in and reads nothing.

Two things keep a visitor out, and the app needs both. Signing in gives the user a session token, and the app finds out who a request is from by that token, never from a DID the request names. The app reads the vault only for a signed-in user who is on the list at the moment of the read, and the vault's encryption refuses anyone the community did not add, so a visitor who reads the vault from the node directly gets nothing either.

Ending a membership revokes the credential, so it no longer matches at sign-in, and takes the member off the list, which ends the sessions they already had, since each read checks the list. The community first removes the member from the vault and rotates the vault's key, so the member has no key to what is shared afterwards (chapter 7), and then takes them off the list and revokes the credential. Admitting, sharing and expelling take turns, because each reads the vault and writes a new version of it, and one must not write over another's.

Each challenge comes with a secret, and signing in needs the secret as well as the answer. A response is an asset on the node, so anyone who reads the node can find its DID and submit it before the user does; the secret, which only whoever asked for the challenge holds, is what binds the answer to them. A web app keeps it in the browser as an `HttpOnly` cookie, as chapter 5's web login does, and the other apps below do the same.

Each step of admitting or expelling a member checks that the node accepted it, since Keymaster reports a change it could not make by returning false, and throws if not. A failed expulsion is unfinished: the community shares nothing until `expel` is called again and succeeds, because the member may still hold the vault's key, and it forgets the credential only at the end, so that the retry can still revoke it. A failed admission is finished by calling `admit` again, which keeps the credential already issued. Announcements read the member list in the same queue as expulsions, so they are not sent to someone being expelled.

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A community that admits members with a credential it issues. Members sign
// in with the credential, read the vault the community shares with them, and
// receive its announcements by dmail. Anyone else can sign in too, and reads
// nothing.
//
// The community runs on a wallet of its own, and names its identity in every
// challenge it creates and checks, so nothing depends on which identity the
// wallet has selected.
export class Community {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
        private readonly schema: string,
        private readonly members: string,
        readonly vaultDid: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Community> {
        const did = await keymaster.createId(name);
        // The kind of credential the community issues.
        const schema = await keymaster.createSchema({
            $schema: 'http://json-schema.org/draft-07/schema#',
            type: 'object',
            properties: { member: { type: 'string' } },
            required: ['member'],
        }, { controller: name });
        // A public list of members, and a vault only they and the community read.
        const members = await keymaster.createGroup(`${name} members`, { controller: name });
        const vault = await keymaster.createVault({ controller: name });
        return new Community(keymaster, name, did, schema, members, vault);
    }

    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();

    // Who each session token belongs to, until it expires. A request carries
    // only the token; the community looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();

    // The credential issued to each member, which ending the membership revokes.
    private readonly credentials = new Map<string, string>();

    // Admitting, sharing and expelling take turns: each reads the vault and
    // writes a new version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Members whose expulsion is unfinished. Until it succeeds, a removed
    // member may still read what is shared, so sharing waits for it.
    private readonly leaving = new Set<string>();

    // Admits a user: issues them a membership credential, which their wallet
    // accepts, adds them to the list and lets them read the vault. Each step
    // checks that the node accepted it. After a failure, calling admit again
    // continues from where it stopped, with the same credential.
    admit(user: string): Promise<string> {
        return this.inTurn(async () => {
            if (this.leaving.has(user)) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            // One credential per member, so revoking it ends the membership.
            let credential = this.credentials.get(user);
            if (!credential) {
                credential = await this.keymaster.issueCredential(
                    await this.keymaster.bindCredential(user, { schema: this.schema, claims: { member: this.name }, identity: this.name }),
                    { controller: this.name },
                );
                this.credentials.set(user, credential);
            }
            if (!await this.keymaster.addGroupMember(this.members, user)) {
                throw new Error('could not add them to the list');
            }
            if (!await this.keymaster.addVaultMember(this.vaultDid, user, this.name)) {
                throw new Error('could not add them to the vault');
            }
            return credential;
        });
    }

    // A challenge that asks for the community's membership credential. A
    // wallet answers it with or without one.
    // It comes with a secret for whoever asked for it, which a web app keeps
    // in the browser as a cookie: the response is an asset on the node, so
    // anyone can read its DID, and only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge(
            { credentials: [{ schema: this.schema, issuers: [this.did] }] },
            { controller: this.name, validUntil: new Date(expires).toISOString() },
        );
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the community's, once, if the
    // request carries the secret given with it, and returns a session token
    // for them. A member is someone who presented the credential and is still
    // on the list; reads check the list again.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string, member: boolean }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this community');
        }
        const member = verified.match && await this.keymaster.testGroup(this.members, verified.responder);
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder, member };
    }

    async share(name: string, text: string): Promise<void> {
        await this.inTurn(async () => {
            if (this.leaving.size > 0) {
                throw new Error('an expulsion is unfinished: call expel again first');
            }
            if (!await this.keymaster.addVaultItem(this.vaultDid, name, Buffer.from(text), this.name)) {
                throw new Error('could not share it');
            }
        });
    }

    // What a signed-in user may read. The community checks the list at each
    // read, so ending a membership also ends the sessions already signed in;
    // the vault's encryption is what keeps everyone else out of the content.
    async read(token: string, name: string): Promise<string> {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now() || !await this.keymaster.testGroup(this.members, session.did)) {
            throw new Error('members only');
        }
        const item = await this.keymaster.getVaultItem(this.vaultDid, name, undefined, this.name);
        return item ? item.toString() : 'no such item';
    }

    // Sends a dmail to every member on the list. It reads the list in turn,
    // so it does not send to someone being expelled.
    async announce(subject: string, body: string): Promise<void> {
        await this.inTurn(async () => {
            const { members } = (await this.keymaster.getGroup(this.members))!;
            const to = members.filter(member => !this.leaving.has(member));
            await this.keymaster.sendDmail(await this.keymaster.createDmail({ to, subject, body }, { controller: this.name }), { identity: this.name });
        });
    }

    // Ends a membership. The community removes the member from the vault and
    // gives the vault a new key, which the member does not get, so they
    // cannot read what is shared afterwards. Then it takes them off the list
    // and revokes their credential. Each step checks that the node accepted
    // it; after a failure the expulsion is unfinished, sharing refuses, and
    // calling expel again repeats the steps, which are safe to repeat. The
    // credential is forgotten last, so a retry can still revoke it.
    expel(user: string): Promise<void> {
        return this.inTurn(async () => {
            const credential = this.credentials.get(user);
            if (!credential) {
                throw new Error('not a member');
            }
            this.leaving.add(user);
            if (!await this.keymaster.removeVaultMember(this.vaultDid, user)) {
                throw new Error('could not remove them from the vault');
            }
            if (!await this.keymaster.rotateVaultKey(this.vaultDid)) {
                throw new Error('could not rotate the vault key');
            }
            if (!await this.keymaster.removeGroupMember(this.members, user)) {
                throw new Error('could not take them off the list');
            }
            if (!await this.keymaster.revokeCredential(credential)) {
                throw new Error('could not revoke the credential');
            }
            this.credentials.delete(user);
            this.leaving.delete(user);
        });
    }
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function community({ keymaster, newKeymaster, log }: Book) {
    const club = await Community.create(keymaster, 'Garden Club');
    await club.share('schedule.txt', 'Seed swap on Saturday at ten.');

    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');

    // Alice joins: the community issues her credential and her wallet accepts it.
    const credential = await club.admit(alice);
    log('Alice accepts her credential:', await alicesWallet.acceptCredential(credential));

    // Each signs in by answering a challenge from their own wallet.
    const signIn = async (wallet: Keymaster) => {
        const { challenge, secret } = await club.challenge();
        return club.signIn(await wallet.createResponse(challenge), secret);
    };
    const aliceIn = await signIn(alicesWallet);
    const bobIn = await signIn(bobsWallet);
    log('Alice signs in:', aliceIn.did === alice, 'member:', aliceIn.member);
    log('Bob signs in:', bobIn.did === bob, 'member:', bobIn.member);

    const read = (user: { token: string }, name = 'schedule.txt') => club.read(user.token, name).catch((error: Error) => `refused (${error.message})`);
    log('Alice reads:', await read(aliceIn));
    log('Bob reads:', await read(bobIn));

    // Bob cannot get round the app by reading the vault from the node either.
    const direct = await bobsWallet.getVaultItem(club.vaultDid, 'schedule.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Bob reads the vault directly:', direct);

    // An answer is used once, and only with the secret given to whoever asked
    // for the challenge. Its DID is public on the node, so a stranger who
    // finds it can submit it, but not the secret.
    const { challenge, secret } = await club.challenge();
    const response = await alicesWallet.createResponse(challenge);
    log('A stranger submits her answer:', await club.signIn(response, 'guessed').then(() => 'signed in', (error: Error) => error.message));
    await club.signIn(response, secret);
    log('The same answer again:', await club.signIn(response, secret).then(() => 'signed in', (error: Error) => error.message));

    // Announcements go to the members by dmail.
    await club.announce('Seed swap', 'Bring your spare seeds on Saturday.');
    for (const [name, wallet] of [['Alice', alicesWallet], ['Bob', bobsWallet]] as const) {
        await wallet.refreshNotices();
        const subjects = Object.values(await wallet.listDmail()).map(item => item.message.subject);
        log(`${name} received:`, subjects);
    }

    // When Alice leaves, her credential is revoked, so it no longer signs her
    // in as a member, and the session she already had reads nothing either.
    await club.expel(alice);
    const after = await signIn(alicesWallet);
    log('Alice after leaving, member:', after.member);
    log('Alice reads in her old session:', await read(aliceIn));

    // What the community shares now is encrypted to the vault's new key,
    // which her wallet does not have.
    await club.share('minutes.txt', 'Next swap in March.');
    const leaked = await alicesWallet.getVaultItem(club.vaultDid, 'minutes.txt').then(() => 'read it', (error: Error) => `refused (${error.message})`);
    log('Alice reads the vault directly:', leaked);
}
```

*`worked-examples/community/community.ts`*

Output:

```text
Alice accepts her credential: true
Alice signs in: true member: true
Bob signs in: true member: false
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (members only)
Bob reads the vault directly: refused (Keymaster: No access to vault)
A stranger submits her answer: not an answer to a challenge of this community
The same answer again: not an answer to a challenge of this community
Alice received: [
  "Seed swap"
]
Bob received: []
Alice after leaving, member: false
Alice reads in her old session: refused (members only)
Alice reads the vault directly: refused (Keymaster: No access to vault)
```

In Python:

```py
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
```

*`worked-examples/community/community.py`*

Output:

```text
Alice accepts her credential: true
Alice signs in: true member: true
Bob signs in: true member: false
Alice reads: Seed swap on Saturday at ten.
Bob reads: refused (members only)
Bob reads the vault directly: refused (No access to vault)
A stranger submits her answer: not an answer to a challenge of this community
The same answer again: not an answer to a challenge of this community
Alice received: [
  "Seed swap"
]
Bob received: []
Alice after leaving, member: false
Alice reads in her old session: refused (members only)
Alice reads the vault directly: refused (No access to vault)
```

The example keeps its sessions, its pending challenges and the credential it issued to each member in memory, so a restart signs everyone out and leaves it unable to expel anyone, since it no longer knows which credential to revoke. A community that keeps running stores them, and the vault's DID, where they survive a restart. It also inherits chapter 5's limit on sign-in: a challenge relayed to a member can be answered by them for someone else.

## A paid API

The API signs its caller in once, with a challenge (chapter 5) and the secret that comes with it, as the community does, and gives it a bearer token. Each call without payment is answered `402` with a Cashu payment request (chapter 9) for the price, single use and from the API's mint only. The caller reads the request, pays at most what it agreed to with `payCashuRequest`, and calls again with the token in a header.

The API redeems the token with `receiveCashu` before it answers. Redeeming is the check: the mint refuses a token already spent, and Keymaster refuses one from a mint the API's wallet has not added. What reached the balance must cover the price, after any fee the mint takes for redeeming; ecash redeemed for a call that is then refused stays with the API. The answer goes back as an asset encrypted to the caller (chapter 7), so only the caller and the API can read it. Encrypting creates an asset on the node, which can fail after the token is redeemed, so when that fails the API records that it owes the caller a forecast, and the caller's next request collects it without paying again. The example keeps that record in memory, so a restart forgets it; an API that keeps running stores it. It does not encrypt before redeeming, because then every refused token would leave an asset on the node.

A redemption can also end with its outcome not known, as when the mint's reply is lost. Keymaster records a redemption before it sends it, so the sats may still reach the API's balance once the wallet settles it, and answering such a payment as refused would keep the caller's money without giving them anything. The API tells the caller that the payment has not settled, and settles it before each later request: once the mint says how it ended, a paid one is owed as a forecast and a refused one is forgotten. Keymaster does not say which redemption a settlement finished, so the API works it out from its balance, which only redemptions change: redemptions take turns, the API counts what each one adds, and it takes no new payment while one is unsettled, so whatever the balance holds beyond its count came from that one. A busy API keeps this count per payment with a wallet that reports each redemption's outcome.

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PaymentRequest, getTokenMetadata } from '@cashu/cashu-ts';
import type Keymaster from '@didcid/keymaster';
import { CashuUnavailableError } from '@didcid/common/errors';
import type { Challenge } from '@didcid/clients/keymaster-types';
import type { Book } from '../../../../../lib/book.js';

// An API that charges for each call in ecash from its node's mint:
//
//   GET  /challenge  a challenge for the caller's wallet to answer, and a
//                    secret that only the caller that asked for it holds
//   POST /session    signs the caller in with the answer and the secret;
//                    returns a bearer token
//   POST /forecast   402 with a Cashu payment request, or, with a token that
//                    pays it, the answer encrypted to the caller
//
// The API runs on a wallet of its own and names its identity in the
// challenges it creates and checks. Its answer is an asset encrypted to the
// caller, so the node stores it and only the caller and the API can read it.
const NAME = 'Forecast API';
const PRICE = 5;

// An API that serves only callers who hold certain credentials names them in
// `credentials`, and its challenge asks for them.
export async function startApi(keymaster: Keymaster, credentials?: Challenge['credentials']) {
    await keymaster.createId(NAME);
    const { url: mint } = await keymaster.addCashu(NAME);

    // Challenges not answered yet, and bearer tokens, each with when it ends.
    // Both are pruned whenever one is added, so unanswered challenges and
    // expired sessions do not pile up.
    const asked = new Map<string, { expires: number, secret: string }>();
    const sessions = new Map<string, { did: string, expires: number }>();
    const LIFETIME = 60 * 60 * 1000;
    const prune = () => {
        const now = Date.now();
        for (const [challenge, { expires }] of asked) {
            if (expires <= now) asked.delete(challenge);
        }
        for (const [token, session] of sessions) {
            if (session.expires <= now) sessions.delete(token);
        }
    };
    const sameMint = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');
    const app = express();
    app.use(express.json());

    app.get('/challenge', async (_req, res) => {
        // A challenge is valid for an hour, as long as the API waits for it.
        const challenge = await keymaster.createChallenge(credentials ? { credentials } : {}, { controller: NAME, validUntil: new Date(Date.now() + LIFETIME).toISOString() });
        prune();
        // The response will be an asset on the node, so anyone can read its
        // DID. The secret shows that whoever signs in with it is the caller
        // that asked for the challenge.
        const secret = randomBytes(32).toString('base64url');
        asked.set(challenge, { expires: Date.now() + LIFETIME, secret });
        res.json({ challenge, secret });
    });

    app.post('/session', async (req, res) => {
        const { response, secret } = req.body ?? {};
        if (typeof response !== 'string' || !response.startsWith('did:') || typeof secret !== 'string') {
            res.status(400).json({ error: 'expected the DID of a response and the secret' });
            return;
        }
        const verified = await keymaster.verifyResponse(response, { identity: NAME, retries: 10 });
        // A challenge of this API, answered once, by the caller that asked for
        // it, with the credentials it asks for, if any, valid and not revoked.
        const pending = asked.get(verified.challenge);
        if (!verified.match || !verified.responder || pending === undefined || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !asked.delete(verified.challenge)) {
            res.status(401).json({ error: 'not an answer to a challenge of this API' });
            return;
        }
        // verifyResponse counts only credentials issued to the responder, but
        // does not check their dates, so the API checks that each one
        // presented is in force now (chapter 6).
        const now = new Date();
        const presented = (verified.vps ?? []) as { validFrom?: string, validUntil?: string }[];
        const inForce = presented.every(vc =>
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
        if (credentials && !inForce) {
            res.status(401).json({ error: 'a credential presented is not in force' });
            return;
        }
        const token = randomBytes(32).toString('base64url');
        prune();
        sessions.set(token, { did: verified.responder, expires: Date.now() + LIFETIME });
        res.json({ token });
    });

    // How many forecasts each caller paid for and has not received. Kept in
    // memory, so a restart forgets them; a real API stores them.
    const owed = new Map<string, number>();
    const owe = (did: string, change: number) => {
        const count = (owed.get(did) ?? 0) + change;
        if (count > 0) owed.set(did, count); else owed.delete(did);
    };

    // Redeeming a token can end with its outcome not known, as when the
    // mint's reply is lost: Keymaster records the redemption before sending
    // it, so the sats may still reach the API's balance when the wallet
    // settles it later. The API tells the outcomes apart by its balance,
    // which only redemptions change, since it spends nothing. Redemptions
    // and settling take turns, the API counts what each redemption adds,
    // and it takes no new payment while one is unsettled, so whatever the
    // balance holds beyond that count came from the unsettled one.
    let turn: Promise<unknown> = Promise.resolve();
    const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
        const next = turn.then(work);
        turn = next.catch(() => undefined);
        return next;
    };
    // Starts from what the wallet already holds, so only what redemptions
    // add is counted. A redemption already open, left by an earlier run,
    // would change the balance later and be taken for a caller's payment,
    // so the API does not start until it has settled.
    const { open: left } = await keymaster.checkCashu(mint, NAME);
    if (left > 0) {
        throw new Error('the wallet has a redemption still open; settle it with checkCashu before starting');
    }
    let counted = (await keymaster.getCashuBalance(mint, NAME)).spendable;
    let unsettled: string | undefined;   // the DID of the caller who paid

    // Settles the unsettled redemption, if the mint now says how it ended,
    // and owes that caller a forecast if it paid.
    const settle = () => inTurn(async () => {
        if (!unsettled) return;
        const { open } = await keymaster.checkCashu(mint, NAME);
        if (open > 0) return;
        const { spendable } = await keymaster.getCashuBalance(mint, NAME);
        if (spendable - counted >= PRICE) owe(unsettled, 1);
        counted = spendable;
        unsettled = undefined;
    });

    app.post('/forecast', async (req, res) => {
        const bearer = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const session = sessions.get(bearer);
        if (!session || session.expires <= Date.now()) {
            sessions.delete(bearer);
            res.status(401).json({ error: 'sign in first' });
            return;
        }

        // A mint that cannot be reached leaves the redemption unsettled, and
        // the caller who paid asks again later.
        await settle().catch(() => undefined);
        if (unsettled === session.did) {
            res.status(503).json({ error: 'your payment has not settled; ask again later without paying' });
            return;
        }

        // A forecast already paid for and not delivered is answered without
        // another payment.
        const answer = { place: req.body?.place, forecast: 'Light rain in the afternoon.' };
        if (owed.has(session.did)) {
            // Claimed before anything is awaited, so two requests cannot
            // collect the same forecast.
            owe(session.did, -1);
            await answerOrOwe(res, answer, session.did);
            return;
        }

        const payment = req.headers['x-cashu'];
        if (typeof payment !== 'string') {
            // Single use, for the price, from this API's mint only.
            const request = new PaymentRequest(undefined, randomBytes(8).toString('hex'), PRICE, 'sat', [mint], 'One forecast', true);
            res.status(402).json({ request: request.toEncodedCreqA() });
            return;
        }

        // What the token says it is, read before redeeming it, so a token from
        // another mint or for less than the price is refused without taking it.
        let metadata;
        try {
            metadata = getTokenMetadata(payment);
        }
        catch {
            res.status(402).json({ error: 'payment refused: not a Cashu token' });
            return;
        }
        if (!sameMint(metadata.mint, mint) || metadata.unit !== 'sat' || metadata.amount.lessThan(PRICE)) {
            res.status(402).json({ error: `expected ${PRICE} sats from ${mint}` });
            return;
        }

        // Redeeming the token checks with the mint that it is unspent, and
        // what reached the balance has to cover the price.
        const redeemed = await inTurn(async () => {
            if (unsettled) {
                return { busy: true } as const;
            }
            try {
                const received = await keymaster.receiveCashu(payment, NAME);
                counted += received.amount;
                return { received } as const;
            }
            catch (error) {
                if (error instanceof CashuUnavailableError) {
                    unsettled = session.did;
                    return { unknown: true } as const;
                }
                return { refused: (error as Error).message } as const;
            }
        });
        if ('busy' in redeemed) {
            res.status(503).json({ error: 'another payment is settling; try again shortly' });
            return;
        }
        if ('unknown' in redeemed) {
            res.status(503).json({ error: 'the payment has not settled; ask again later without paying' });
            return;
        }
        if ('refused' in redeemed) {
            res.status(402).json({ error: `payment refused: ${redeemed.refused}` });
            return;
        }
        const { received } = redeemed;
        if (!sameMint(received.mint, mint) || received.amount < PRICE) {
            res.status(402).json({ error: `received ${received.amount} sats of ${PRICE}` });
            return;
        }

        await answerOrOwe(res, answer, session.did);
    });

    // The caller has paid. If the answer cannot be made now, the API owes it,
    // and the caller's next request collects it without paying again.
    async function answerOrOwe(res: express.Response, answer: object, did: string) {
        try {
            res.json({ answer: await keymaster.encryptJSON(answer, did, { controller: NAME }) });
        }
        catch {
            owe(did, 1);
            res.status(503).json({ error: 'paid, but the answer could not be made; ask again without paying' });
        }
    }

    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function paidApi({ keymaster, newKeymaster, log }: Book) {
    const api = await startApi(keymaster);
    try {
        // The caller is a program with a wallet of its own, funded from the mint.
        const callersWallet = await newKeymaster();
        await callersWallet.createId('Weather app');
        await callersWallet.addCashu();
        await fund(callersWallet, 20);

        const post = (path: string, body: object, headers: Record<string, string> = {}) => fetch(`${api.base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
        });

        // Sign in: answer the API's challenge.
        const { challenge, secret } = await (await fetch(`${api.base}/challenge`)).json();
        const response = await callersWallet.createResponse(challenge);
        const { token } = await (await post('/session', { response, secret })).json();
        const auth = { authorization: `Bearer ${token}` };
        log('The same answer again:', (await post('/session', { response, secret })).status);

        // The first call is answered with a payment request.
        const asked = await post('/forecast', { place: 'Lisbon' }, auth);
        const { request } = await asked.json();
        const terms = await callersWallet.decodeCashuRequest(request);
        log('Call without payment:', asked.status, 'asks for', terms.amount, 'sats');

        // The caller pays at most what it agreed to, and calls again with the token.
        if (terms.amount > 10) {
            throw new Error('more than this app pays for a forecast');
        }
        const paid = await callersWallet.payCashuRequest(request, { max: 10 });
        const answered = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        const { answer } = await answered.json();
        log('Paid call:', answered.status);
        log('Forecast:', await callersWallet.decryptJSON(answer));

        // A token is spent once.
        const again = await post('/forecast', { place: 'Lisbon' }, { ...auth, 'x-cashu': paid.token });
        log('The same token again:', again.status, (await again.json()).error);

        // Only the caller and the API can read the answer.
        const strangersWallet = await newKeymaster();
        await strangersWallet.createId('Stranger');
        log('A stranger reads it:', await strangersWallet.decryptJSON(answer).then(() => 'yes', () => 'no'));
        log('The caller\'s balance:', (await callersWallet.getCashuBalance()).spendable);
    }
    finally {
        api.close();
    }
}

// The stack's mint pays its own invoices; on a real node the user pays the
// quote's invoice from a Lightning wallet.
export async function fund(wallet: Keymaster, amount: number) {
    const quote = await wallet.createCashuMintQuote(amount);
    for (let attempt = 1; ; attempt++) {
        try {
            return await wallet.claimCashuMintQuote(quote.quote);
        }
        catch (error) {
            if (!(error as Error).message.startsWith('Cashu quote not paid') || attempt >= 30) {
                throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 2000));
        }
    }
}
```

*`worked-examples/paid-api/paid-api.ts`*

Output:

```text
The same answer again: 401
Call without payment: 402 asks for 5 sats
Paid call: 200
Forecast: {
  "place": "Lisbon",
  "forecast": "Light rain in the afternoon."
}
The same token again: 402 payment refused: Cashu token already spent
A stranger reads it: no
The caller's balance: 15
```

A token is a bearer instrument, so it travels only over HTTPS and is never logged. A caller that wants to pay by Lightning instead uses L402 (chapter 9), which Drawbridge applies to the node's own API; this API takes ecash because the app, not the node, sets its price.

## A publishing site

The site is a Memeplex client (chapter 10) with an identity of its own. A user signs in, the site shows them a grant request as a link, and their wallet creates the grant on a registry the request lists. The site finds a signed-in user's grants with `grantsFrom`, keeps those in force that allow posts (`liveGrants`, `allows`), and publishes under the earliest. The user is the author of what the site publishes; the site holds it until it hands it over.

A grant counts from when its creation is anchored, and a post is listed from when its own creation is anchored and the indexer has read it. On a node, the chain mediator anchors and the indexer reads the node's changes every few seconds; the example does both itself with `anchor` and `startIndexer` from [`node.ts`](source/examples/publishing/node.ts).

```ts
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import { IndexerClient, MemeplexClient, allows, liveGrants } from '@didcid/memeplex/client';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor, startIndexer } from '../../publishing/node.js';

// A publishing site: a Memeplex client with an identity of its own. Users sign
// in with their wallets and grant the site the right to publish posts for
// them; the site publishes under their grants and lists what they published
// from an indexer.
//
// The site runs on a wallet of its own, and names its identity in each
// challenge, grant request and publication.
export class PublishingSite {
    // Challenges not answered yet, each with when it expires and the secret
    // given to whoever asked for it; the expired ones are dropped whenever a
    // challenge is added.
    private readonly asked = new Map<string, { expires: number, secret: string }>();
    // Who each session token belongs to, until it expires. A request carries
    // only the token; the site looks up who it is.
    private readonly sessions = new Map<string, { did: string, expires: number }>();
    private readonly client: MemeplexClient;
    private readonly reader: IndexerClient;

    constructor(private readonly keymaster: Keymaster, gatekeeper: GatekeeperInterface, indexer: string, private readonly name: string) {
        this.client = new MemeplexClient({ keymaster, gatekeeper, identity: name });
        this.reader = new IndexerClient(indexer);
    }

    // A challenge, and a secret for whoever asked for it, which a web app
    // keeps in the browser as a cookie. The response is an asset on the node,
    // so anyone can read its DID; only the secret shows that the one signing
    // in is the one who asked.
    async challenge(): Promise<{ challenge: string, secret: string }> {
        const expires = Date.now() + 60 * 60 * 1000;
        const challenge = await this.keymaster.createChallenge({}, { controller: this.name, validUntil: new Date(expires).toISOString() });
        for (const [pending, { expires: until }] of this.asked) {
            if (until <= Date.now()) this.asked.delete(pending);
        }
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret });
        return { challenge, secret };
    }

    // Signs in whoever answered a challenge of the site's, once, if the
    // request carries the secret given with that challenge, and returns a
    // session token for them.
    async signIn(response: string, secret: string): Promise<{ token: string, did: string }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: this.name, retries: 10 });
        const pending = this.asked.get(verified.challenge);
        if (!verified.match || !verified.responder || !pending || pending.expires <= Date.now() || !sameSecret(pending.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this site');
        }
        const now = Date.now();
        for (const [token, session] of this.sessions) {
            if (session.expires <= now) this.sessions.delete(token);
        }
        const token = randomBytes(32).toString('base64url');
        this.sessions.set(token, { did: verified.responder, expires: now + 24 * 60 * 60 * 1000 });
        return { token, did: verified.responder };
    }

    private userOf(token: string): string {
        const session = this.sessions.get(token);
        if (!session || session.expires <= Date.now()) {
            throw new Error('sign in first');
        }
        return session.did;
    }

    private readonly links = new Map<string, Promise<{ link: string, expires: number }>>();

    // A grant request for a signed-in user's wallet, as a link: one for each
    // user, reused until the request expires (an hour after it was made), so
    // a retry or a second page view offers the same request.
    async grantLink(token: string): Promise<string> {
        const user = this.userOf(token);
        let made = this.links.get(user);
        const current = made && await made.catch(() => undefined);
        if (!current || current.expires <= Date.now()) {
            made = (async () => {
                const { did, link } = await this.keymaster.memeplexRequestGrant(this.name, { actions: ['memeplex:post'], identity: this.name });
                const validUntil = (await this.keymaster.resolveDID(did)).didDocumentRegistration?.validUntil;
                return { link, expires: validUntil ? Date.parse(validUntil) : 0 };
            })();
            made.catch(() => this.links.delete(user));
            this.links.set(user, made);
            return (await made).link;
        }
        return current.link;
    }

    // The grant the site publishes a user's post under: the earliest of the
    // user's grants to the site that is in force and allows posts. A grant
    // counts from when its creation is anchored.
    private async grantFor(user: string): Promise<string | undefined> {
        const live = liveGrants(await this.client.grantsFrom(user));
        return live.find(grant => grant.user === user && allows(grant, 'post'))?.did;
    }

    async publish(token: string, text: string): Promise<string> {
        const user = this.userOf(token);
        const grant = await this.grantFor(user);
        if (!grant) {
            throw new Error('no grant from this user is in force');
        }
        return this.keymaster.memeplexPublish({ kind: 'post', text }, { grant, identity: this.name });
    }

    // A user's posts as the indexer lists them: published, newest first.
    async posts(user: string): Promise<string[]> {
        const { publications } = await this.reader.timeline([user]);
        return publications.map(publication => String(publication.memeplex?.text));
    }
}

// Compares two secrets in a time that does not depend on where they differ.
export function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function site({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // The node in this process runs no chain mediator or indexer, so the
    // example anchors and serves the indexer itself (chapter 10).
    const indexer = await startIndexer(gatekeeper);
    try {
        await keymaster.createId('Garden Notes');
        const notes = new PublishingSite(keymaster, gatekeeper, indexer.url, 'Garden Notes');

        const alicesWallet = await newKeymaster();
        const alice = await alicesWallet.createId('Alice');
        const bobsWallet = await newKeymaster();
        await bobsWallet.createId('Bob');

        const signIn = async (wallet: Keymaster) => {
            const { challenge, secret } = await notes.challenge();
            return notes.signIn(await wallet.createResponse(challenge), secret);
        };
        const failure = (work: Promise<unknown>) => work.then(() => 'done', (error: Error) => error.message);

        // Alice signs in, and her wallet grants the site the link it shows her.
        const aliceIn = await signIn(alicesWallet);
        log('Alice signs in:', aliceIn.did === alice);
        const link = await notes.grantLink(aliceIn.token);
        log('The site shows:', link);
        log('The same request again:', await notes.grantLink(aliceIn.token) === link);
        await alicesWallet.createGrant(link);
        log('Before her grant is anchored:', await failure(notes.publish(aliceIn.token, 'Too soon.')));
        await anchor(gatekeeper);

        // The site publishes for Alice. Her posts are hers: she is their author.
        await notes.publish(aliceIn.token, 'The tomatoes are in.');
        await notes.publish(aliceIn.token, 'First beans today.');

        // Bob signs in too, and has granted nothing.
        const bobIn = await signIn(bobsWallet);
        log('Bob publishes:', await failure(notes.publish(bobIn.token, 'Hello.')));

        // A response's DID is public, so someone who finds Alice's next
        // response on the node can submit it, but not the secret her browser
        // holds.
        const asked = await notes.challenge();
        const alicesAnswer = await alicesWallet.createResponse(asked.challenge);
        log('A stranger submits her answer:', await failure(notes.signIn(alicesAnswer, 'guessed')));
        log('Alice signs in with it:', (await notes.signIn(alicesAnswer, asked.secret)).did === alice);

        // A post counts once it is anchored and the indexer has read it.
        await indexer.poll();
        log('Before the block:', await notes.posts(alice));
        await anchor(gatekeeper);
        await indexer.poll();
        // Both posts are in one block, which the indexer lists in DID order,
        // so they are sorted here to print the same on every run.
        log('Alice\'s posts:', (await notes.posts(alice)).sort());
    }
    finally {
        await indexer.close();
    }
}
```

*`worked-examples/publishing/site.ts`*

Output:

```text
Alice signs in: true
The site shows: archon://auth?grant=did:cid:…1
The same request again: true
Before her grant is anchored: no grant from this user is in force
Bob publishes: no grant from this user is in force
A stranger submits her answer: not an answer to a challenge of this site
Alice signs in with it: true
Before the block: []
Alice's posts: [
  "First beans today.",
  "The tomatoes are in."
]
```

Signing in takes the answer and the secret that came with the challenge, as in the community above.

A site that keeps running needs what the example leaves out: a store for sessions and challenges, a per-user limit on how often it publishes, since each post is an operation anchored on a chain, and a way for users to see and move what it holds for them. Memepool (`services/memepool`) is such a site, built from these same parts.

## A notary

A DID anchored on a chain gives an app a time that nobody can move earlier, including whoever created the DID. A version's `didDocumentMetadata.timestamp.upperBound` is the block that anchored it (chapter 3), so whatever that version holds existed by that block. The notary uses this to prove that a document existed by a given time without anyone having to trust the notary: the user stamps the document by creating an asset that holds its SHA-256 hash on `BTC:mainnet`, and anyone with the document and the stamp's DID checks it on a node of their own. A node answers what its own stored history says, so a checker who asks someone else's node trusts that node; running one's own node removes that trust, since it reads the anchoring block from the chain.

The check reads the stamp's first version, the creation, with `versionSequence: 1`. The asset's controller can change it later, but every version is kept, so a later change gets a later block and leaves the first version's time as it was. The check does not rely on `confirmed`, because a creation counts as confirmed from the start; a stamp that no block has anchored yet has no upper bound, and proves nothing about time until it has one. The example anchors the stamp itself with `anchor` from [`node.ts`](source/examples/publishing/node.ts); on a node, the chain mediator anchors it in its next batch, which on Bitcoin takes as long as the node takes to fill and confirm a batch.

```ts
import { createHash } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

// The chain whose blocks give the time. A version's upper bound is the block
// that anchored it, so the stamp must be created on a chain registry.
const REGISTRY = 'BTC:mainnet';

function sha256(document: Buffer): string {
    return createHash('sha256').update(document).digest('hex');
}

// Stamps a document: creates an asset holding its hash on the chain. The
// document itself stays with the user; only its hash is public.
export async function stamp(keymaster: Keymaster, document: Buffer): Promise<string> {
    return keymaster.createAsset({ notarized: { sha256: sha256(document) } }, { registry: REGISTRY });
}

export interface Block {
    height: number;
    time: string;
}

export interface Existed {
    // The block that anchored the stamp: the document existed by then.
    by: Block;
    // The latest block the stamp's creator said they had seen, if any. This
    // is the creator's choice, so it shows only that the stamp was made after
    // that block at the earliest, and says nothing about the document.
    after?: Block;
}

// Checks a document against a stamp, from the stamp's DID alone, on the
// checker's own node.
// It reads the stamp's first version, the creation, so a later change to the
// asset cannot change the time it reports.
export async function check(gatekeeper: GatekeeperInterface, did: string, document: Buffer): Promise<Existed | null> {
    // `verify` checks the creation's signature again instead of relying on what
    // the node stored.
    const first = await gatekeeper.resolveDID(did, { versionSequence: 1, verify: true });
    const data = first.didDocumentData as { notarized?: { sha256?: unknown } } | undefined;

    if (first.didDocumentRegistration?.type !== 'asset' || first.didDocumentRegistration?.registry !== REGISTRY || data?.notarized?.sha256 !== sha256(document)) {
        return null;
    }

    // A creation counts as confirmed from the start, so `confirmed` does not
    // say it is anchored. Only the upper bound does.
    const { upperBound, lowerBound } = first.didDocumentMetadata?.timestamp ?? {};
    if (!upperBound) {
        return null;
    }

    return {
        by: { height: upperBound.height, time: upperBound.timeISO },
        after: lowerBound && { height: lowerBound.height, time: lowerBound.timeISO },
    };
}

// Prints which blocks a check reports.
const blocks = (existed: Existed | null) => existed && { by: existed.by.height, after: existed.after?.height };

export default async function notary({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Alice');
    const contract = Buffer.from('Alice agrees to deliver 40 jars of honey by June.');

    // Alice stamps her document. Until a block anchors the stamp, it proves
    // nothing about time.
    const did = await stamp(keymaster, contract);
    log('Before anchoring:', blocks(await check(gatekeeper, did, contract)));

    // On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper, REGISTRY);
    log('After anchoring:', blocks(await check(gatekeeper, did, contract)));

    // Any other document fails, even one differing by a character.
    log('Another document:', blocks(await check(gatekeeper, did, Buffer.from('Alice agrees to deliver 400 jars of honey by June.'))));

    // Alice changes the asset later, and that change is anchored in a later
    // block. The stamp's first version, and the time it reports, stay as
    // they were.
    await keymaster.mergeData(did, { notarized: { sha256: sha256(Buffer.from('a different document')) } });
    await anchor(gatekeeper, REGISTRY);
    const latest = await gatekeeper.resolveDID(did);
    log('Latest version:', latest.didDocumentMetadata?.versionSequence, 'anchored in block', latest.didDocumentMetadata?.timestamp?.upperBound?.height);
    log('Checked again:', blocks(await check(gatekeeper, did, contract)));

    // Anyone with a copy of the document can stamp it too, so a stamp shows
    // that the document's hash existed by its block, not who wrote it, and not
    // that it did not exist earlier.
    const bobsWallet = await newKeymaster();
    await bobsWallet.createId('Bob');
    const copy = await stamp(bobsWallet, contract);
    await anchor(gatekeeper, REGISTRY);
    const bobs = await check(gatekeeper, copy, contract);
    // Bob's stamp was made after block 2, the latest his Keymaster knew of,
    // so it has a lower bound too.
    log('Bob\'s stamp:', blocks(bobs));
    log('Signed by Bob:', (await gatekeeper.resolveDID(copy)).didDocument?.controller === (await bobsWallet.fetchIdInfo()).did);
}
```

*`worked-examples/notary/notary.ts`*

Output:

```text
Before anchoring: null
After anchoring: {
  "by": 1
}
Another document: null
Latest version: 2 anchored in block 2
Checked again: {
  "by": 1
}
Bob's stamp: {
  "by": 3,
  "after": 2
}
Signed by Bob: true
```

In Python, against the book's test node, which anchors on request:

```py
import hashlib

from keymaster import Keymaster
from keymaster.gatekeeper_client import GatekeeperClient

from book import Book, anchor, run

# The chain whose blocks give the time. A version's upper bound is the block
# that anchored it, so the stamp must be created on a chain registry.
REGISTRY = "BTC:mainnet"


def sha256(document: bytes) -> str:
    return hashlib.sha256(document).hexdigest()


# Stamps a document: creates an asset holding its hash on the chain. The
# document itself stays with the user; only its hash is public.
async def stamp(keymaster: Keymaster, document: bytes) -> str:
    return await keymaster.create_asset({"notarized": {"sha256": sha256(document)}}, {"registry": REGISTRY})


# Checks a document against a stamp, from the stamp's DID alone, on the
# checker's own node. Returns the block that anchored the stamp, by which the
# document existed, and the latest block the stamp's creator said they had
# seen, if any, which is the creator's choice and says nothing about the
# document. It reads the stamp's first version, the creation, so a later
# change to the asset cannot change the time it reports.
async def check(gatekeeper: GatekeeperClient, did: str, document: bytes) -> dict | None:
    # `verify` checks the creation's signature again instead of relying on
    # what the node stored.
    first = await gatekeeper.resolve_did(did, {"versionSequence": 1, "verify": True})
    registration = first.get("didDocumentRegistration") or {}
    data = first.get("didDocumentData") or {}
    notarized = data.get("notarized") if isinstance(data, dict) else None

    if registration.get("type") != "asset" or registration.get("registry") != REGISTRY \
            or not isinstance(notarized, dict) or notarized.get("sha256") != sha256(document):
        return None

    # A creation counts as confirmed from the start, so `confirmed` does not
    # say it is anchored. Only the upper bound does.
    timestamp = (first.get("didDocumentMetadata") or {}).get("timestamp") or {}
    upper, lower = timestamp.get("upperBound"), timestamp.get("lowerBound")
    if not upper:
        return None

    existed = {"by": {"height": upper["height"], "time": upper["timeISO"]}}
    if lower:
        existed["after"] = {"height": lower["height"], "time": lower["timeISO"]}
    return existed


# Prints which blocks a check reports.
def blocks(existed: dict | None) -> dict | None:
    if existed is None:
        return None
    shown = {"by": existed["by"]["height"]}
    if "after" in existed:
        shown["after"] = existed["after"]["height"]
    return shown


async def notary(book: Book) -> None:
    keymaster, gatekeeper, log = book.keymaster, book.gatekeeper, book.log
    await keymaster.create_id("Alice")
    contract = b"Alice agrees to deliver 40 jars of honey by June."

    # Alice stamps her document. Until a block anchors the stamp, it proves
    # nothing about time.
    did = await stamp(keymaster, contract)
    log("Before anchoring:", blocks(await check(gatekeeper, did, contract)))

    # On a node, the chain mediator anchors the stamp in its next batch.
    await anchor(gatekeeper)
    log("After anchoring:", blocks(await check(gatekeeper, did, contract)))

    # Any other document fails, even one differing by a character.
    log("Another document:", blocks(await check(gatekeeper, did, b"Alice agrees to deliver 400 jars of honey by June.")))

    # Alice changes the asset later, and that change is anchored in a later
    # block. The stamp's first version, and the time it reports, stay as
    # they were.
    await keymaster.merge_data(did, {"notarized": {"sha256": sha256(b"a different document")}})
    await anchor(gatekeeper)
    metadata = (await gatekeeper.resolve_did(did))["didDocumentMetadata"]
    log("Latest version:", metadata["versionSequence"], "anchored in block", metadata["timestamp"]["upperBound"]["height"])
    log("Checked again:", blocks(await check(gatekeeper, did, contract)))

    # Anyone with a copy of the document can stamp it too, so a stamp shows
    # that the document's hash existed by its block, not who wrote it, and
    # not that it did not exist earlier.
    bobs_wallet = await book.new_keymaster()
    await bobs_wallet.create_id("Bob")
    copy = await stamp(bobs_wallet, contract)
    await anchor(gatekeeper)
    # Bob's stamp was made after block 2, the latest his Keymaster knew of,
    # so it has a lower bound too.
    log("Bob's stamp:", blocks(await check(gatekeeper, copy, contract)))
    controller = (await gatekeeper.resolve_did(copy))["didDocument"]["controller"]
    log("Signed by Bob:", controller == (await bobs_wallet.fetch_id_info())["did"])


run(notary)
```

*`worked-examples/notary/notary.py`*

Output:

```text
Before anchoring: null
After anchoring: {
  "by": 1
}
Another document: null
Latest version: 2 anchored in block 2
Checked again: {
  "by": 1
}
Bob's stamp: {
  "by": 3,
  "after": 2
}
Signed by Bob: true
```

A stamp proves only that the hash existed by the block. It does not show who wrote the document, since anyone with a copy can stamp it, as Bob does in the example, and it does not show that the document did not exist earlier. A version may also have a `lowerBound`: Keymaster names the latest block it knows of when it creates the operation, and nobody can name a block before it exists, so the stamp was made after that block. The creator chooses which block to name, though, so the lower bound limits only how early the stamp could have been made, and says nothing about the document. Only the hash is public, so a document that must stay private stays with the user; a short or guessable document can be found from its hash, and the user adds a random value to such a document before stamping it.

A production notary has no server at all: stamping and checking are a few lines in the user's own wallet or app. What it adds is waiting for the anchor, and keeping the DID with the document, since the stamp cannot be found from the document alone.

## Product provenance

An asset can pass from hand to hand, and every version it has had stays readable, each signed by whoever held it when it was written. A provenance record uses this: each item is an asset that its maker creates, holding a description and a list of records. Each holder adds a record and transfers the asset to the next with `transferAsset`, and anyone with the item's DID reads its whole history and sees who wrote each step.

The history is read with `resolveVersions` (chapter 3, "Finding DIDs and following changes"), which returns every version of the DID. Who wrote a version follows from the node's rule for an asset: its creation is signed by the controller it names, and every later version must be signed by the controller of the version before it, so a transfer is signed by the holder giving the item away, and the next record by the one who received it. The check first resolves the latest version with `verify: true`, which checks the signature of every version up to it again instead of relying on what the node stored, and accepts only an asset. As with the notary, a node answers what its own stored history says, so a checker who asks someone else's node trusts that node.

An update replaces the asset's data as a whole component, and `mergeData` replaces each top-level member it is given, so a holder adding a record reads the list and writes it back with the record added. The same holds for a holder who changes or removes records written before theirs, which nothing prevents, so the history lists every record a version added and marks a version that changed or removed earlier ones.

```ts
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';

// One step in an item's life, as the holder at that step wrote it.
export interface Record {
    step: string;
    note?: string;
}

interface Item {
    provenance?: { item?: unknown; records?: unknown };
}

// The maker creates the item: an asset holding its description and the first
// record. The maker is its controller.
export async function make(keymaster: Keymaster, item: string, note: string): Promise<string> {
    return keymaster.createAsset({ provenance: { item, records: [{ step: 'made', note }] } });
}

// The current holder adds a record. An update replaces the asset's data as a
// whole component, and mergeData replaces each top-level member it is given,
// so the holder reads the list and writes it back with the new record added.
export async function record(keymaster: Keymaster, did: string, entry: Record): Promise<void> {
    const data = (await keymaster.resolveDID(did)).didDocumentData as Item | undefined;
    const records = Array.isArray(data?.provenance?.records) ? data.provenance.records : [];
    await keymaster.mergeData(did, { provenance: { ...data?.provenance, records: [...records, entry] } });
}

// What one version of the item says, and who wrote it.
export interface Step {
    version: number;
    // The DID whose key signed this version. A creation is signed by the
    // controller it names; every later version must be signed by the
    // controller of the version before it.
    writtenBy: string;
    // The controller after this version: a transfer changes it.
    heldBy: string;
    // The records this version added after those already there.
    added?: Record[];
    // Whether this version changed or removed records written before it.
    rewritten?: boolean;
}

// Reads an item's whole history from its DID alone, on the checker's own node.
export async function history(gatekeeper: GatekeeperInterface, did: string): Promise<Step[] | null> {
    // `verify` checks every operation's signature again, up to the latest
    // version, instead of relying on what the node stored.
    const latest = await gatekeeper.resolveDID(did, { verify: true });
    if (latest.didDocumentRegistration?.type !== 'asset') {
        return null;
    }

    const [versions] = await gatekeeper.resolveVersions([did]);
    const steps: Step[] = [];
    let before: Record[] = [];
    let previous: string | undefined;

    for (const version of versions) {
        const heldBy = version.didDocument?.controller;
        if (!heldBy) {
            return null;
        }
        const records = (version.didDocumentData as Item | undefined)?.provenance?.records;
        const list = Array.isArray(records) ? records as Record[] : [];
        // The records before this version must still be there, unchanged and
        // in order, for what follows them to count as added.
        const kept = before.length <= list.length && before.every((entry, i) => JSON.stringify(entry) === JSON.stringify(list[i]));
        const added = kept ? list.slice(before.length) : [];
        steps.push({
            version: Number(version.didDocumentMetadata?.versionSequence),
            writtenBy: previous ?? heldBy,
            heldBy,
            ...(added.length > 0 && { added }),
            ...(!kept && { rewritten: true }),
        });
        before = list;
        previous = heldBy;
    }

    return steps;
}

export default async function provenance({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    const maker = keymaster;
    const makerDid = await maker.createId('Maker');
    const shipper = await newKeymaster();
    const shipperDid = await shipper.createId('Shipper');
    const seller = await newKeymaster();
    const sellerDid = await seller.createId('Seller');
    const buyer = await newKeymaster();
    const buyerDid = await buyer.createId('Buyer');
    const names = new Map([[makerDid, 'Maker'], [shipperDid, 'Shipper'], [sellerDid, 'Seller'], [buyerDid, 'Buyer']]);

    // The maker makes a jar of honey and hands it to the shipper.
    const jar = await make(maker, 'Jar of honey, batch 17', 'Harvested in June');
    await maker.transferAsset(jar, shipperDid);

    // The shipper records the journey and hands it to the seller. A record is
    // only what its writer says: "kept cold" is signed, not proved.
    await record(shipper, jar, { step: 'shipped', note: 'Kept cold' });
    await shipper.transferAsset(jar, sellerDid);
    await record(seller, jar, { step: 'received' });

    // Before buying, the buyer reads the history and sees who wrote each step.
    const show = (steps: Step[] | null) => steps?.map(step => ({
        version: step.version,
        writtenBy: names.get(step.writtenBy),
        heldBy: names.get(step.heldBy),
        ...(step.added && { added: step.added.map(entry => entry.step) }),
        ...(step.rewritten && { rewritten: true }),
    }));
    log('History:', show(await history(gatekeeper, jar)));

    // A holder can rewrite the records before theirs, since each version
    // replaces the whole list, but the history shows which version did.
    await seller.mergeData(jar, { provenance: { item: 'Jar of honey, batch 17', records: [{ step: 'made', note: 'Harvested in June' }, { step: 'received' }] } });
    log('After the seller drops the shipper\'s record:', show(await history(gatekeeper, jar))?.at(-1));

    // The seller sells it: the buyer holds it now, and can add records or
    // hand it on in turn. Nobody can add a step under someone else's name.
    await seller.transferAsset(jar, buyerDid);
    log('Held by:', names.get((await gatekeeper.resolveDID(jar)).didDocument?.controller ?? ''));
    try {
        await record(seller, jar, { step: 'recalled' });
    } catch (error) {
        log('The seller adds a record after selling it:', (error as Error).message);
    }
}
```

*`worked-examples/provenance/provenance.ts`*

Output:

```text
History: [
  {
    "version": 1,
    "writtenBy": "Maker",
    "heldBy": "Maker",
    "added": [
      "made"
    ]
  },
  {
    "version": 2,
    "writtenBy": "Maker",
    "heldBy": "Shipper"
  },
  {
    "version": 3,
    "writtenBy": "Shipper",
    "heldBy": "Shipper",
    "added": [
      "shipped"
    ]
  },
  {
    "version": 4,
    "writtenBy": "Shipper",
    "heldBy": "Seller"
  },
  {
    "version": 5,
    "writtenBy": "Seller",
    "heldBy": "Seller",
    "added": [
      "received"
    ]
  }
]
After the seller drops the shipper's record: {
  "version": 6,
  "writtenBy": "Seller",
  "heldBy": "Seller",
  "rewritten": true
}
Held by: Buyer
The seller adds a record after selling it: Unknown ID
```

The history proves who signed each step, not that what they wrote is true: a shipper that writes "kept cold" has signed that claim, nothing more. It shows only what holders chose to write, since a holder can add nothing, and it does not stop a holder from transferring the item to anyone, including someone the next buyer has never heard of. What it rules out is a step written in someone else's name: once the seller has transferred the item, the seller's Keymaster cannot sign an update of it (`Unknown ID`, since the item's controller is no longer in the seller's wallet), and the node refuses an update signed by anyone but the current holder.

A production version knows its parties: the buyer checks that the maker is the maker it expects, for example by a credential the maker holds (chapter 6), since anyone can create an asset that claims to describe a jar of honey. It also ties the item to the physical thing, such as a label carrying the DID, which no record on the node can do.

## Encrypted file sharing

A vault (chapter 7) is a shared folder: its owner adds files and chooses who can read them, and each member reads them from their own wallet, with no server in between. The folder below holds one vault. Every file is encrypted to the vault's key and stored on the node, and the vault's item list, which names each file with its size, type and hash, is encrypted too, so the node sees neither names nor contents. A small file's ciphertext, under 8 KB, is also kept in the vault's own data, so reading it needs no second request.

The folder runs on a wallet of its own, like the community, because `removeVaultMember` and `rotateVaultKey` act as the wallet's current identity. Its changes take turns, since each reads the vault and writes a new version of it.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A shared folder: a vault that its owner fills with files and shares with
// other identities, who read it from their own wallets. Only the owner adds
// files and changes who can read them; a member only reads.
//
// The folder runs on a wallet of its own. It names its identity where
// Keymaster lets it, but removing a member and rotating the key act as the
// wallet's current identity, so that identity must be the folder's.
export class SharedFolder {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly owner: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, owner: string): Promise<SharedFolder> {
        return new SharedFolder(keymaster, owner, await keymaster.createVault({ controller: owner }));
    }

    // Changes to the vault take turns: each reads the vault and writes a new
    // version of it, and one must not write over another's.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Stores a file. Its bytes are encrypted to the vault's key and stored on
    // the node; the vault's item list, also encrypted, names it.
    put(name: string, bytes: Buffer): Promise<void> {
        return this.inTurn(async () => {
            if (this.unfinished) {
                throw new Error('a removal is unfinished: call unshare again first');
            }
            if (!await this.keymaster.addVaultItem(this.did, name, bytes, this.owner)) {
                throw new Error(`could not store ${name}`);
            }
        });
    }

    share(member: string): Promise<void> {
        return this.inTurn(async () => {
            // False for a change the node did not accept, and for the owner.
            if (!await this.keymaster.addVaultMember(this.did, member, this.owner)) {
                throw new Error(`could not share with ${member}`);
            }
        });
    }

    // Stops sharing with several identities at once. Removing a member takes
    // their copy of the key out of the vault's current version, but earlier
    // versions still hold it, so the vault gets a new key afterwards. The
    // rotation stores every file again, so it runs once, after the last
    // removal. Until it succeeds, a removed member can read anything added;
    // after a failure `put` refuses until this is called again and succeeds.
    // Removing someone already removed throws no error; it only writes the
    // member list again.
    private unfinished = false;
    unshare(members: string[]): Promise<void> {
        return this.inTurn(async () => {
            this.unfinished = true;
            // Each returns false for a change the node did not accept (and a
            // removal of the owner), which leaves the removal unfinished too.
            for (const member of members) {
                if (!await this.keymaster.removeVaultMember(this.did, member)) {
                    throw new Error(`could not remove ${member}`);
                }
            }
            if (!await this.keymaster.rotateVaultKey(this.did)) {
                throw new Error('could not rotate the key');
            }
            this.unfinished = false;
        });
    }
}

// What a member sees: each file's name, size and type.
async function listing(wallet: Keymaster, folder: string, options = {}) {
    const items = await wallet.listVaultItems(folder, options);
    return Object.entries(items).map(([name, item]) => ({ name, bytes: item.bytes, type: item.type }));
}

const tryRead = (wallet: Keymaster, folder: string, name: string, options = {}) =>
    wallet.getVaultItem(folder, name, options).then(
        bytes => bytes ? bytes.toString('utf8').slice(0, 40) : 'not in this version',
        (error: Error) => `refused (${error.message})`,
    );

export default async function fileSharing({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    await keymaster.createId('Dana');
    const folder = await SharedFolder.create(keymaster, 'Dana');

    const users = new Map<string, { wallet: Keymaster, did: string }>();
    for (const name of ['Alice', 'Bob', 'Carol']) {
        const wallet = await newKeymaster();
        users.set(name, { wallet, did: await wallet.createId(name) });
    }
    const alice = users.get('Alice')!;
    const bob = users.get('Bob')!;

    for (const { did } of users.values()) {
        await folder.share(did);
    }

    // A short note and a 2 MB survey file. The vault keeps a small file's
    // ciphertext in its own data; every file's ciphertext is also stored on
    // the node, where the vault names it by CID.
    const survey = Buffer.alloc(2 * 1024 * 1024, 'transect 4, plot 12, 31 bees\n');
    await folder.put('notes.txt', Buffer.from('Survey the east meadow first.'));
    await folder.put('survey.csv', survey);

    log('Alice sees:', await listing(alice.wallet, folder.did));
    const read = await alice.wallet.getVaultItem(folder.did, 'survey.csv');
    log('Alice reads the survey, unchanged:', read?.equals(survey));

    // The version before anyone is removed, which Bob may have read.
    const before = Number((await gatekeeper.resolveDID(folder.did)).didDocumentMetadata?.versionSequence);

    // Dana stops sharing with Bob and Carol, with one rotation, and adds a
    // file afterwards.
    await folder.unshare([bob.did, users.get('Carol')!.did]);
    await folder.put('plan.txt', Buffer.from('Move the hives on Friday.'));

    log('Alice reads the new plan:', await tryRead(alice.wallet, folder.did, 'plan.txt'));
    log('Bob reads the new plan:', await tryRead(bob.wallet, folder.did, 'plan.txt'));

    // Bob keeps what was shared with him: the version he could read still
    // opens with his copy of the old key. The new plan is not in it.
    const old = { versionSequence: before };
    log('Bob reads the notes in the old version:', await tryRead(bob.wallet, folder.did, 'notes.txt', old));
    log('Bob looks for the plan in the old version:', await tryRead(bob.wallet, folder.did, 'plan.txt', old));

    // What anyone reading the vault's DID sees: its public key and salt, the
    // encrypted config, members and items, a hash of the item list, and one
    // key copy for the owner and each member. No file names.
    const vault = ((await gatekeeper.resolveDID(folder.did)).didDocumentData as { vault: Record<string, unknown> }).vault;
    log('The vault on the node:', Object.keys(vault));
    log('Key copies:', Object.keys(vault.keys as object).length);
    log('Names visible in the vault:', ['notes.txt', 'survey.csv', 'plan.txt'].filter(name => JSON.stringify(vault).includes(name)));
}
```

*`worked-examples/file-sharing/file-sharing.ts`*

Output:

```text
Alice sees: [
  {
    "name": "notes.txt",
    "bytes": 29,
    "type": "text/plain"
  },
  {
    "name": "survey.csv",
    "bytes": 2097152,
    "type": "text/plain"
  }
]
Alice reads the survey, unchanged: true
Alice reads the new plan: Move the hives on Friday.
Bob reads the new plan: refused (Keymaster: No access to vault)
Bob reads the notes in the old version: Survey the east meadow first.
Bob looks for the plan in the old version: not in this version
The vault on the node: [
  "version",
  "publicJwk",
  "salt",
  "config",
  "members",
  "keys",
  "items",
  "sha256"
]
Key copies: 2
Names visible in the vault: []
```

Stopping sharing with someone takes two steps. `removeVaultMember` takes their copy of the key out of the vault's current version, but earlier versions keep it, so the folder then calls `rotateVaultKey`, which gives the vault a new key and stores every file again encrypted to it. That costs as much as the folder is large, so the folder removes several members and rotates once. A former member keeps what they could read before: the earlier versions still open with their old key, and anything they downloaded is theirs. What they cannot read is anything added after the rotation. If a removal or the rotation fails, `put` refuses to add anything until `unshare` has been called again and finished (chapter 14).

A file goes through the node's buffered routes, so its size is limited by the node: `ARCHON_GATEKEEPER_UPLOAD_LIMIT` and `ARCHON_GATEKEEPER_DOWNLOAD_LIMIT`, 10 MB by default, apply to the ciphertext, which is base64url text about a third larger than the file, so the largest file is about 7.5 MB. A vault item cannot be streamed or read by byte range: it is encrypted as one AES-GCM message, whose tag covers the whole of it, so a range of the ciphertext cannot be decrypted or checked on its own, and the Keymaster reads and decrypts the whole item. An app that needs larger files, or ranges, splits a file into parts and stores each as its own item, encrypted and checked separately. A file meant for anyone is better stored unencrypted with `createFile` or `createFileStream` (chapter 4), which the node streams with byte ranges.

The node and anyone reading the vault's DID see what chapter 7 lists: the number of key copies, which is the number of members plus one, when each version was made, and the size of the vault's data, which grows with the small files kept in it. Members see each other, since the member list is encrypted to the vault's key; `createVault({ secretMembers: true })` hides it from them. A production folder keeps the DID of each folder's vault, the members it shares with, and whether a removal is unfinished, where it can find them after a restart; the example keeps that last one in memory, so a restart between a removal and its rotation would let it add files under the old key.

## Signing in to an existing app through Herald

An app that already supports OpenID Connect can sign its users in with their wallets with no change to its code: its operator registers it with Herald and configures it with Herald's addresses (chapter 5). Grafana is the example here, version 10.4, the version a node runs in its `observability` profile (chapter 12); any app with a generic OpenID Connect or OAuth 2 login is set up the same way.

The node's operator registers the app once, with `POST /names/oauth/clients` on the node's public address, the header `X-Archon-Admin-Key` set to the node's admin key, and the body `{ "name": "Grafana", "redirect_uris": ["https://grafana.example/login/generic_oauth"] }`. Grafana's redirect address is the address its users open, followed by `/login/generic_oauth`, and Herald accepts a sign-in only for an address registered exactly as Grafana sends it. Herald answers with `client_id` and `client_secret`, which go to Grafana; the admin key does not. Herald keeps the client in its database, so it survives a restart. The secret is shown only in this answer; an operator who loses it removes the client with `DELETE /names/oauth/clients/<client_id>` and registers the app again.

Grafana is then configured with these settings, here as the environment variables of its container; each is the setting of the same name in the `[auth.generic_oauth]` section of its configuration file (or `[server]` for the first):

| Setting | Value |
|---|---|
| `GF_SERVER_ROOT_URL` | The address users open, `https://grafana.example`, from which Grafana builds its redirect address. |
| `GF_AUTH_GENERIC_OAUTH_ENABLED` | `true` |
| `GF_AUTH_GENERIC_OAUTH_NAME` | `Archon`, the name of the sign-in button Grafana shows. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_ID` | The `client_id` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_CLIENT_SECRET` | The `client_secret` Herald returned. |
| `GF_AUTH_GENERIC_OAUTH_SCOPES` | `openid profile email` |
| `GF_AUTH_GENERIC_OAUTH_AUTH_URL` | `<node>/names/oauth/authorize` |
| `GF_AUTH_GENERIC_OAUTH_TOKEN_URL` | `<node>/names/oauth/token` |
| `GF_AUTH_GENERIC_OAUTH_API_URL` | `<node>/names/oauth/userinfo` |
| `GF_AUTH_GENERIC_OAUTH_USE_PKCE` | `true` |
| `GF_AUTH_GENERIC_OAUTH_LOGIN_ATTRIBUTE_PATH` | `sub`, so that a user's Grafana login is their DID. |
| `GF_AUTH_GENERIC_OAUTH_EMAIL_ATTRIBUTE_PATH` | `not_null(email, sub)`, so that a user without an email address is still signed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_PATH` | `` contains(`["did:cid:…", "did:cid:…"]`, sub) && 'Viewer' ``, listing the DIDs allowed in. |
| `GF_AUTH_GENERIC_OAUTH_ROLE_ATTRIBUTE_STRICT` | `true` |

`<node>` is the node's public address, `ARCHON_DRAWBRIDGE_PUBLIC_HOST`, which is also where Herald's discovery document (`/names/oauth/.well-known/openid-configuration`) says these endpoints are; Grafana 10.4's generic login does not read discovery, so they are given one by one. Grafana sends PKCE with `S256`, which is the only method Herald accepts, and Herald takes the client secret either in a header or in the body, so Grafana's `auth_style` needs no setting.

A user who presses the button is sent to Herald's page, which shows a challenge as a QR code and a link to the wallet Herald is configured with (`ARCHON_HERALD_WALLET_URL`). Their wallet answers it, Herald's page sends the browser back to Grafana with a code, and Grafana exchanges the code for an ID token whose subject is the user's DID. Grafana takes the login from `sub`, as configured, and the display name from `name`, which is the user's Herald name, or their DID if they have none.

Signing in proves which DID the user controls, not that they may use the app: without the last two settings, Grafana gives every DID that signs in its default role, so anyone with a wallet would be let in. The role expression gives `Viewer` to the DIDs listed and nothing to any other, and `ROLE_ATTRIBUTE_STRICT` refuses a sign-in that gets no role. A role can come from the expression too (`'Admin'` for some DIDs, `'Viewer'` for others), and to admit members of a group or holders of a credential instead of a fixed list, the app needs code of its own, as the community above has. Herald's tokens state an `email` only where Herald delivers mail to that address itself: `<name>@<domain>` for a user with a Herald name, while its email bridge is on. Grafana 10.4 refuses a sign-in that has no email address, so the email setting falls back to the DID, which Grafana then keeps as the user's email; do not configure Grafana to find users by email or send mail to it.


## A members-only vote

A poll (chapter 7) lets a club vote without a server of its own: the members vote from their own wallets, and the club's organiser counts. Here the club keeps its members in a group, and a vote's voters are the members when the vote opens. The organiser is a member who runs the vote on a wallet of their own, because creating a poll, changing its voters, counting and publishing act as the wallet's current identity. Recording a ballot names the organiser, and the poll's changes take turns, since each reads the poll's vault and writes a new version of it.

A member votes with `votePoll`, which makes the ballot an asset of the member's, encrypted to the organiser and the member, and `sendBallot`, which sends the organiser a notice naming it. The organiser records it with `updatePoll`. The example passes each ballot straight to the organiser; a running organiser finds them in its notices instead, since `refreshNotices({ identity })` records every ballot it finds (chapter 8). Anyone who is not a voter is refused twice: their wallet cannot decrypt the poll, so `votePoll` fails before a ballot exists, and `updatePoll` refuses a ballot whose author, the identity that created it, is not a voter, and a ballot that was ever controlled by anyone else, since an asset can be transferred to any identity. A member who votes again replaces their ballot, because the poll files ballots by voter. A member who leaves the club is taken off the poll with `removePollVoter`, which also gives the poll a new key, so they cannot read ballots or results added later, and a ballot they cast no longer counts, since the count covers only current voters; a member who joins after the vote opened is not a voter unless the organiser adds them.

```ts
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
```

*`worked-examples/vote/vote.ts`*

Output:

```text
Mallory votes: refused (Invalid parameter: pollId)
Erin sees, before she has voted: [
  "Alice for Alice",
  "Bob for Bob",
  "Carol for Alice"
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After Erin votes, final: true
Alice reads the result: spoil: 0, Alice: 3, Bob: 1
Alice reads who voted how: false
```

In Python:

```py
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
```

*`worked-examples/vote/vote.py`*

Output:

```text
Mallory votes: refused (Invalid parameter: pollId)
Erin sees, before she has voted: [
  "Alice for Alice",
  "Bob for Bob",
  "Carol for Alice"
]
Votes: {
  "eligible": 4,
  "received": 3,
  "pending": 1
} final: false
After Erin votes, final: true
Alice reads the result: spoil: 0, Alice: 3, Bob: 1
Alice reads who voted how: false
```

A poll's owner is always one of its voters, so the vote is final when every voter and the organiser have voted, or at the deadline, and `publishPoll` refuses before then. The deadline is checked by the voter's Keymaster in `votePoll` and by the organiser's in `updatePoll`, each against its own clock; nothing on the node enforces it.

What the poll keeps private, and from whom, decides what kind of election it can run:

- Other members and other nodes cannot read a ballot. Members can see which voters have voted, because the poll files ballots by voter, and once the result is published they see the count, without who voted how.
- The organiser sees every ballot with its voter, at any time, before the deadline too. A poll is not a secret ballot with respect to its organiser.
- The organiser alone decides which ballots are recorded, and members cannot check the count against the ballots. The published result is the organiser's statement.

So a poll suits a vote where the members trust the organiser with both their votes and the count, such as a club choosing a date or a chair. Where they do not, the organiser can publish with `{ reveal: true }`, so that each voter can check their own vote in the result, at the cost of every member seeing who voted how; an election that needs votes secret from everyone, and a count anyone can check, needs a protocol built for that, which polls are not.

The example keeps the vote in memory. A production organiser stores the poll's DID, records ballots from its notices as they arrive, and publishes once the vote is final.

## A secure messaging app

A messenger built on Archon needs no messaging server. Each user runs the app on their own wallet, on their own device, and the app talks only to a node: a message is a dmail (chapter 8), a vault on the node that only its sender and recipients can read, and a notice tells each recipient's wallet where to find it. The messenger uses dmail rather than DIDComm because dmail needs nothing but a node, while DIDComm needs a relay and a recipient that has published an endpoint; a dmail also waits on the node for a recipient who is offline, which is what a messenger needs most. DIDComm is the choice for an app whose users are reached through DIDComm software outside Archon (chapter 8, "Which one to use").

A contact is a DID saved under a name in the wallet with `addAlias`. A user can give the DID itself, read from a QR code or a link, or an address `name@domain`, which `checkAddress` looks up by asking the domain (chapter 5). The address belongs to the DID only because the domain says so, so the app shows the DID beside the name and keeps the DID, never the address (chapter 14). The example below adds a contact by DID, since an address needs a domain that answers over HTTPS.

A group chat is a group (chapter 7) owned by whoever starts it, whose members are the chat's members. A dmail cannot name a group, so a message to a chat is one dmail to everyone in the group when it is sent, and its subject names the chat. That is also how someone removed from a chat stops receiving it: the chat's owner removes them from the group, and every later message is encrypted to the members left. Each member reads the group from their own node, so a member whose node has not yet received the owner's change still sends to the old list: on `hyperswarm` that takes seconds, and until it arrives the removed member can receive what that member says. Only the owner's own sends are sure to leave the removed member out at once, so a chat that needs that has members pass their messages to the owner, who sends them on. They keep the messages they received before, which are separate dmails they can still read. Anyone can write a chat's DID in a subject, so the app shows a message in the chat only when its author is in the chat now, and otherwise as a message to the user alone. The author is the dmail's controller at its first version, as with a challenge's response (chapter 5), since a dmail can be transferred like any asset.

```ts
import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A messenger: each user runs it on their own wallet, on their own device,
// and it talks only to a node. There is no messaging server. A message is a
// dmail (chapter 8), a vault on the node encrypted to its sender and its
// recipients, and a notice tells each recipient's wallet where to find it.
export class Messenger {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Messenger> {
        return new Messenger(keymaster, name, await keymaster.createId(name));
    }

    // Changes to a chat take turns, and so does reading who is in it to send
    // a message: each change reads the group and writes a new version of it,
    // and one must not write over another's or send to a list that is being
    // changed.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Saves a contact under a name in the wallet, from a DID or from an
    // address `name@domain`. An address belongs to a DID only when its domain
    // says so, which checkAddress asks over HTTPS (chapter 5).
    async addContact(name: string, didOrAddress: string): Promise<string> {
        let did = didOrAddress;
        if (!did.startsWith('did:')) {
            const found = await this.keymaster.checkAddress(did);
            if (found.status !== 'claimed' || !found.did) {
                throw new Error(`${didOrAddress} names no DID`);
            }
            did = found.did;
        }
        await this.keymaster.addAlias(name, did);
        return did;
    }

    // Sends a message to one or more identities, named by DID or contact.
    async send(to: string[], subject: string, body: string): Promise<string> {
        const message = await this.keymaster.createDmail({ to, subject, body }, { controller: this.name });
        await this.keymaster.sendDmail(message, { identity: this.name });
        return message;
    }

    // Starts a group chat: a group of this identity's, whose members are the
    // chat's members, its owner included. Only the owner can change it.
    startChat(name: string, members: string[]): Promise<string> {
        return this.inTurn(async () => {
            const chat = await this.keymaster.createGroup(name, { controller: this.name });
            for (const member of [this.did, ...members]) {
                if (!await this.keymaster.addGroupMember(chat, member)) {
                    throw new Error(`could not add ${member} to the chat`);
                }
            }
            return chat;
        });
    }

    removeFromChat(chat: string, member: string): Promise<void> {
        return this.inTurn(async () => {
            if (!await this.keymaster.removeGroupMember(chat, member)) {
                throw new Error(`could not remove ${member} from the chat`);
            }
        });
    }

    // Sends a message to a group chat: one dmail to everyone in the group
    // now, apart from the sender. A dmail cannot name a group, and naming the
    // members at the time of sending is what keeps someone removed from the
    // chat from receiving what is said after.
    say(chat: string, body: string): Promise<string> {
        return this.inTurn(async () => {
            const group = await this.keymaster.getGroup(chat);
            if (!group) {
                throw new Error(`no chat ${chat}`);
            }
            if (!group.members.includes(this.did)) {
                throw new Error('not in the chat');
            }
            return this.send(group.members.filter(member => member !== this.did), `chat ${chat}`, body);
        });
    }

    // Collects what arrived since the last check and returns every message
    // in the inbox, in the order the wallet filed them. A message waits on the node while the
    // recipient is offline, and its notice for seven days.
    async inbox(): Promise<{ did: string, from: string, chat?: string, body: string }[]> {
        await this.keymaster.refreshNotices({ identity: this.name });
        const dmail = await this.keymaster.listDmail({ identity: this.name });
        const received = [];

        for (const [did, item] of Object.entries(dmail)) {
            if (!item.tags.includes('inbox')) {
                continue;
            }
            // The author is whoever created the message: listDmail names the
            // dmail's current controller, which a transfer could change.
            const first = await this.keymaster.resolveDID(did, { versionSequence: 1 });
            const from = first.didDocument?.controller ?? '';
            // Anyone can write a chat's DID in a subject, so a message is
            // shown in a chat only when its author is in the chat now, and
            // otherwise as a message to this user alone.
            const named = /^chat (did:\S+)$/.exec(item.message.subject)?.[1];
            const chat = named && (await this.inChat(named, from)) ? named : undefined;
            received.push({ did, from, chat, body: item.message.body });
        }
        return received;
    }

    private async inChat(chat: string, did: string): Promise<boolean> {
        return !!(await this.keymaster.getGroup(chat))?.members.includes(did);
    }
}

export default async function messaging({ newKeymaster, gatekeeper, log }: Book) {
    const alice = await Messenger.create(await newKeymaster(), 'Alice');
    const bob = await Messenger.create(await newKeymaster(), 'Bob');
    const carolsWallet = await newKeymaster();
    const carol = await Messenger.create(carolsWallet, 'Carol');
    const names = new Map([[alice.did, 'Alice'], [bob.did, 'Bob'], [carol.did, 'Carol']]);
    const show = async (who: Messenger) => (await who.inbox()).map(message =>
        `${names.get(message.from)}${message.chat ? ' in the chat' : ''}: ${message.body}`);

    // Alice saves Bob as a contact by his DID, and writes to him by name.
    await alice.addContact('Bob', bob.did);
    await alice.send(['Bob'], 'Saturday', 'Are you coming to the garden on Saturday?');

    // Bob is offline. Alice starts a chat with Bob and Carol and says
    // something there while he is away.
    const chat = await alice.startChat('garden', [bob.did, carol.did]);
    await alice.say(chat, 'The shed key is under the blue pot.');

    // Bob comes back and finds both messages waiting.
    log('Bob reads:', await show(bob));
    await bob.say(chat, 'Thanks, I will bring the seedlings.');
    log('Carol reads:', await show(carol));

    // Alice removes Carol from the chat. What is said afterwards is sent to
    // the members left, so Carol does not receive it.
    await alice.removeFromChat(chat, carol.did);
    const later = await bob.say(chat, 'Moving the hives on Friday.');
    log('Alice reads:', await show(alice));
    log('Carol reads:', await show(carol));

    // Carol cannot read it either, even knowing its DID.
    try {
        await carolsWallet.getDmailMessage(later);
        log('Carol reads the later message');
    }
    catch (error) {
        log('Carol cannot read the later message:', (error as Error).message);
    }

    // What anyone reading the node sees of a message: its sender, and a
    // notice that names its recipients. The words stay encrypted.
    const doc = await gatekeeper.resolveDID(later);
    log('Sender of the later message is Bob:', doc.didDocument?.controller === bob.did);
    log('The chat\'s members are public:', ((await gatekeeper.resolveDID(chat)).didDocumentData as { group: { members: string[] } }).group.members.map(did => names.get(did)));
}
```

*`worked-examples/messaging/messaging.ts`*

Output:

```text
Bob reads: [
  "Alice: Are you coming to the garden on Saturday?",
  "Alice in the chat: The shed key is under the blue pot."
]
Carol reads: [
  "Alice in the chat: The shed key is under the blue pot.",
  "Bob in the chat: Thanks, I will bring the seedlings."
]
Alice reads: [
  "Bob in the chat: Thanks, I will bring the seedlings.",
  "Bob in the chat: Moving the hives on Friday."
]
Carol reads: [
  "Alice in the chat: The shed key is under the blue pot.",
  "Bob in the chat: Thanks, I will bring the seedlings."
]
Carol cannot read the later message: Keymaster: No access to vault
Sender of the later message is Bob: true
The chat's members are public: [
  "Alice",
  "Bob"
]
```

A recipient who is offline finds their messages when the app next calls `refreshNotices`, which the app does when it starts and then from time to time. The dmail stays on the node for as long as its vault exists, but its notice expires after seven days and is shared between nodes on a best-effort basis, so a production app also lets a user ask a contact to send again, or the sender sends a new notice for a dmail that was not answered. Nothing tells the sender that a message arrived or was read; an app that shows that sends a receipt as another message.

What the messenger keeps private, and from whom:

- There is no app server, so nothing in between holds messages, contacts or keys. The wallet holds the user's keys and contacts, and backs them up as chapter 3 describes.
- The node, and anyone who reads it, cannot read a message: its text and its list of recipients are encrypted to the vault's key, which only the sender and the recipients hold.
- The node, and anyone who reads it, can see who wrote to whom and when: the dmail's creator is the sender, the notice names the recipients, and each version has a time. A group is a public asset, so a chat's members and owner are public too. An app that must hide who talks to whom from anyone reading a node can use DIDComm with `{ anoncrypt: true }` (chapter 8): then only the relay sees envelopes, and an envelope names the recipient's key and not the sender's, so the recipient learns who sent it only from what the message says.
- There is no forward secrecy. A message is encrypted to keys derived from each user's recovery phrase, so anyone who obtains a user's phrase can read every message the user could read, past and future. A messenger that needs forward secrecy, as Signal provides, needs keys that change with each conversation, which dmail does not have.

The example keeps the chat's DID in memory. A production app stores its users' chats and contacts in the wallet, as aliases, so that they survive a restart and travel with the wallet's backup.

## An exchange with an age check

An exchange sells items that users own: each item is an asset, and selling it transfers the asset to the buyer with `transferAsset`, as the provenance record above passes an item from hand to hand. Some items may be bought only by adults, and the buyer proves it with a credential (chapter 6) from an issuer the exchange trusts to check ages.

Only an asset's controller can transfer it: `transferAsset` writes a new version of the asset, which the node accepts only when it is signed by the controller of the version before. So an exchange that is to deliver what it sells has to hold it. Here the seller transfers an item to the exchange, waits for the transfer to be anchored, and then lists it, and the exchange transfers it to the buyer once it has been paid, or back to the seller who withdraws it. The exchange knows who the seller is from the item's history (`resolveVersions`): the controller of the version before the transfer to the exchange signed that transfer. Listing, withdrawing and buying each start with an answer to a challenge of the exchange's (chapter 5), so the exchange knows who is asking, and it lists an item only for the identity that transferred it and returns it only to that identity. Each challenge is for one action on one item, and for listing or buying at one price, which its `description` states so that the user's wallet shows what they agree to; the exchange refuses an answer for anything else, and a buyer's answer for a listing that has changed since. Each comes with a secret, as in the community above.

The items are on a chain registry (`BTC:mainnet` here), and the exchange counts an item as its own only once the transfer to it is anchored. Until then the transfer can still be replaced: a seller who signed a second transfer of the same version can release it, and of two competing successors that neither is anchored, every node keeps the one with the lower operation CID (chapter 1), so the item could go to the seller's accomplice after the sale. `confirmed` is not enough to rule this out on a registry that does not anchor, where an unanchored version can be reported as confirmed; the anchoring block, `timestamp.upperBound`, is. The exchange's own transfers to buyers and back to sellers need no wait, since the exchange signs nothing competing; a buyer who wants the same certainty waits for the transfer to them to be anchored. The example anchors its transfers itself with `anchor` from [`node.ts`](source/examples/publishing/node.ts), as the publishing site does.

The age credential says only `over18: true`, and nothing else about its subject. A holder presents a credential whole, with every claim in it: Keymaster has no way to show some claims of a credential and hide the rest. So the issuer, which checks a birth date, puts only the answer in the credential, and the exchange learns that the issuer found the buyer over 18, never the date. The challenge for an item for adults asks for a credential of that schema from the issuers the exchange trusts, and `verifyResponse` matches only when the buyer presents one that is valid and not revoked. It does not check the credential's dates or what it says, so the exchange checks that the credential is about the buyer, says `over18: true`, and is in force now.

The exchange takes the listing off before it awaits the payment, so two buyers at once cannot both pay for one item, and puts it back if the payment is refused. A payment whose outcome is not known, as after a timeout, keeps the item off sale, so that it cannot be sold twice, until `settle` asks the payment's outcome again by the reference the exchange gave it, and sells or relists the item. An item owed or unsettled cannot be listed again. Listing, withdrawing, buying, settling and delivering take turns, because each reads what the exchange holds and changes it across awaits. Once paid, the item is owed to the buyer, and the exchange transfers it. Payment and transfer are not one step, and either can fail; the order makes the failure safe. A payment refused transfers nothing. A transfer that fails after the payment leaves the item with the exchange, where nobody else can move it now that the transfer to the exchange is anchored, so the exchange tries again; trying again after a transfer that did happen changes nothing, because `transferAsset` returns true when the asset already has that controller. The example is paid from a ledger so that it runs without a mint; a real exchange takes ecash with `receiveCashu` or a Lightning payment (chapter 9), as the paid API above does. A seller who withdraws an item is owed it back in the same way, so a transfer back that fails is tried again too. A real exchange stores what is owed, what is unsettled and what each seller is paid, since a restart would otherwise lose them.

```ts
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type Keymaster from '@didcid/keymaster';
import type { GatekeeperInterface } from '@didcid/clients/gatekeeper-types';
import type { Book } from '../../../../../lib/book.js';
import { anchor } from '../../publishing/node.js';

// How the exchange is paid. A real exchange takes ecash with receiveCashu or
// a Lightning payment (chapter 9), as the paid API does; the example passes
// in a ledger so that it runs without a mint.
export interface Payments {
    // Takes the amount from the buyer, once for each reference. 'refused'
    // means nothing was taken; a throw means the outcome is not known, as
    // after a timeout.
    take(from: string, amount: number, reference: string): Promise<'paid' | 'refused'>;
    // What became of the payment with that reference, or a throw while that
    // is still not known.
    outcome(reference: string): Promise<'paid' | 'refused'>;
}

export interface Listing {
    item: string;
    seller: string;
    price: number;
    adultsOnly: boolean;
}

// What an answer to one of the exchange's challenges is for: one action, on
// one item, and for buying or listing, at one price.
export type Terms =
    | { action: 'offer', item: string, price: number, adultsOnly: boolean }
    | { action: 'buy', item: string, price: number, adultsOnly: boolean }
    | { action: 'withdraw', item: string };

// The chain that items are held on. Until a transfer is anchored, a competing
// transfer signed by the same controller can replace it, so the exchange
// counts an item as its own only once the transfer to it is anchored.
export const REGISTRY = 'BTC:mainnet';

const NAME = 'Exchange';
const LIFETIME = 10 * 60 * 1000;
const AGE_REFUSED = 'this item is for adults: show a credential that you are over 18';

// An exchange that holds what it sells. A seller transfers an item, an asset
// on a chain registry, to the exchange, and lists it once the transfer is
// anchored; the exchange transfers it to whoever buys it, or back to the
// seller who withdraws it. Only an asset's controller can transfer it, so
// holding the items is what lets the exchange deliver one once it has been
// paid, without waiting on the seller.
export class Exchange {
    private readonly listings = new Map<string, Listing>();
    // Challenges this exchange gave out and has not seen answered, each with
    // what it is for, the secret given to whoever asked for it, and for
    // buying, the listing it was given for.
    private readonly asked = new Map<string, { expires: number, secret: string, terms: Terms, listing?: Listing }>();
    // Items owed and not yet transferred: to a buyer who paid, or back to a
    // seller who withdrew.
    private readonly owed = new Map<string, string>();
    // Items whose payment has an unknown outcome, kept off sale until it is
    // settled.
    private readonly unsettled = new Map<string, { listing: Listing, buyer: string, reference: string }>();
    // What the exchange owes each seller for what it sold.
    private readonly payouts = new Map<string, number>();

    private constructor(
        private readonly keymaster: Keymaster,
        private readonly gatekeeper: GatekeeperInterface,
        private readonly payments: Payments,
        // The credential that proves a buyer's age: its schema, and the
        // issuers whose word the exchange takes for it.
        private readonly age: { schema: string, issuers: string[] },
        readonly did: string,
    ) {}

    // Listing, withdrawing, buying, settling and delivering take turns: each
    // reads what the exchange holds and changes it, across awaits, and one
    // must not act on what another is changing. A busy exchange takes turns
    // per item instead, so that a slow payment holds up only its own item.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    static async create(keymaster: Keymaster, gatekeeper: GatekeeperInterface, payments: Payments, age: { schema: string, issuers: string[] }): Promise<Exchange> {
        return new Exchange(keymaster, gatekeeper, payments, age, await keymaster.createId(NAME));
    }

    // Copies, so that a caller cannot change a listing.
    list(): Listing[] {
        return [...this.listings.values()].map(listing => ({ ...listing }));
    }

    payoutOf(seller: string): number {
        return this.payouts.get(seller) ?? 0;
    }

    owedCount(): number {
        return this.owed.size;
    }

    unsettledCount(): number {
        return this.unsettled.size;
    }

    // A challenge to answer before listing, withdrawing or buying, for that
    // action on that item and at that price alone, which its description
    // states so that the user's wallet shows what they are agreeing to. A
    // challenge to buy is at the item's price now, and one for an item for
    // adults asks for a credential of the age schema from an issuer the
    // exchange trusts. It comes with a secret for whoever asked for it: the
    // response is an asset on the node, so anyone can read its DID, and only
    // the secret shows that the one acting is the one who asked.
    async challenge(request: { action: 'offer', item: string, price: number, adultsOnly?: boolean } | { action: 'buy' | 'withdraw', item: string }): Promise<{ challenge: string, secret: string }> {
        let terms: Terms;
        let listing: Listing | undefined;
        if (request.action === 'offer') {
            if (!Number.isSafeInteger(request.price) || request.price <= 0) {
                throw new Error('a price is a whole number of sats above 0');
            }
            terms = { action: 'offer', item: request.item, price: request.price, adultsOnly: request.adultsOnly ?? false };
        } else if (request.action === 'buy') {
            listing = this.listings.get(request.item);
            if (!listing) {
                throw new Error('not for sale');
            }
            terms = { action: 'buy', item: listing.item, price: listing.price, adultsOnly: listing.adultsOnly };
        } else {
            terms = { action: 'withdraw', item: request.item };
        }
        let description = `Withdraw ${terms.item}`;
        if (terms.action === 'offer') {
            description = `List ${terms.item} for ${terms.price} sats${terms.adultsOnly ? ', for adults only' : ''}`;
        } else if (terms.action === 'buy') {
            description = `Buy ${terms.item} for ${terms.price} sats`;
        }

        const now = Date.now();
        for (const [old, { expires }] of this.asked) {
            if (expires <= now) this.asked.delete(old);
        }
        const expires = now + LIFETIME;
        const ofAge = terms.action === 'buy' && terms.adultsOnly;
        const challenge = await this.keymaster.createChallenge(
            { description, ...(ofAge && { credentials: [{ schema: this.age.schema, issuers: this.age.issuers }] }) },
            { controller: NAME, validUntil: new Date(expires).toISOString() });
        const secret = randomBytes(32).toString('base64url');
        this.asked.set(challenge, { expires, secret, terms, listing });
        return { challenge, secret };
    }

    // Checks an answer to one of this exchange's challenges, once, with the
    // secret given with it, and returns who answered, what the answer is for
    // and the credentials they presented.
    private async answer(response: string, secret: string): Promise<{ responder: string, terms: Terms, listing?: Listing, vps: unknown[] }> {
        const verified = await this.keymaster.verifyResponse(response, { identity: NAME });
        const asked = this.asked.get(verified.challenge);
        if (!verified.responder || !asked || asked.expires <= Date.now() || !sameSecret(asked.secret, secret) || !this.asked.delete(verified.challenge)) {
            throw new Error('not an answer to a challenge of this exchange');
        }
        if (!verified.match) {
            throw new Error(asked.terms.action === 'buy' && asked.terms.adultsOnly ? AGE_REFUSED : 'the answer does not meet the challenge');
        }
        return { responder: verified.responder, terms: asked.terms, listing: asked.listing, vps: verified.vps ?? [] };
    }

    // Who transferred an item to the exchange: the controller of the version
    // before the item's latest, which signed the transfer. Null unless the
    // exchange holds the item and received it in its latest version, on the
    // chain registry. A transfer that no block has anchored yet has no upper
    // bound, and the exchange does not count it, because a competing
    // transfer from the same version could still replace it.
    private async sellerOf(item: string): Promise<string | null> {
        const [versions] = await this.gatekeeper.resolveVersions([item]);
        const latest = versions.at(-1);
        const before = versions.at(-2);
        if (latest?.didDocumentRegistration?.type !== 'asset' || latest.didDocumentRegistration.registry !== REGISTRY || latest.didDocument?.controller !== this.did) {
            return null;
        }
        if (!latest.didDocumentMetadata?.timestamp?.upperBound) {
            throw new Error('the transfer to the exchange is not anchored yet');
        }
        return before?.didDocument?.controller ?? null;
    }

    // The seller has transferred the item to the exchange, the transfer is
    // anchored, and the seller lists it, with an answer that shows they are
    // the one who transferred it and the price they agreed to.
    async offer(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'offer') {
            throw new Error('this answer is not for listing');
        }
        const { item, price, adultsOnly } = terms;
        await this.inTurn(async () => {
            const seller = await this.sellerOf(item);
            if (!seller || seller !== responder) {
                throw new Error('the exchange does not hold this item for you');
            }
            if (this.listings.has(item) || this.owed.has(item) || this.unsettled.has(item)) {
                throw new Error('already listed or sold');
            }
            this.listings.set(item, { item, seller, price, adultsOnly });
        });
    }

    // The seller takes an item back before it is sold.
    async withdraw(response: string, secret: string): Promise<void> {
        const { responder, terms } = await this.answer(response, secret);
        if (terms.action !== 'withdraw') {
            throw new Error('this answer is not for withdrawing');
        }
        const { item } = terms;
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing || listing.seller !== responder) {
                throw new Error('not your listing');
            }
            // The item is owed back to the seller from now on, and transferred
            // as a sold item is, so a transfer that fails is tried again.
            this.listings.delete(item);
            this.owed.set(item, listing.seller);
            await this.transfer(item);
        });
    }

    // Sells an item to whoever answered the challenge, at the price the
    // challenge stated. verifyResponse checks that a credential matches the
    // schema and an issuer asked for and is not revoked, but not its dates or
    // what it says, so the exchange checks those itself (chapter 6).
    async buy(response: string, secret: string): Promise<void> {
        const { responder, terms, listing: askedFor, vps } = await this.answer(response, secret);
        if (terms.action !== 'buy') {
            throw new Error('this answer is not for buying');
        }
        const { item } = terms;
        await this.inTurn(async () => {
            const listing = this.listings.get(item);
            if (!listing) {
                throw new Error('not for sale');
            }
            // The listing must be the one the challenge was given for: an item
            // withdrawn and listed again, even at the same price, is a new
            // listing.
            if (listing !== askedFor) {
                throw new Error('the listing has changed: ask for a new challenge');
            }
            if (listing.adultsOnly && !this.adult(terms.adultsOnly, vps)) {
                throw new Error(AGE_REFUSED);
            }
            // Only a payment refused puts the item back on sale: one whose
            // outcome is not known keeps it off sale until it is settled, so
            // that it is not sold twice.
            this.listings.delete(item);
            const reference = randomUUID();
            let outcome;
            try {
                outcome = await this.payments.take(responder, listing.price, reference);
            } catch (error) {
                this.unsettled.set(item, { listing, buyer: responder, reference });
                throw error;
            }
            this.record(item, listing, responder, outcome);
            await this.transfer(item);
        });
    }

    // Whether the responder showed a credential of the age schema, from an
    // issuer the exchange trusts, that says they are over 18 and is in force
    // now. verifyResponse keeps only credentials issued to the responder.
    private adult(ofAge: boolean, vps: unknown[]): boolean {
        const now = new Date();
        const shown = vps as { validFrom?: string, validUntil?: string, credentialSubject?: { over18?: unknown } }[];
        return ofAge && shown.some(vc => vc.credentialSubject?.over18 === true &&
            (!vc.validFrom || new Date(vc.validFrom) <= now) &&
            (!vc.validUntil || new Date(vc.validUntil) > now));
    }

    // Asks again what became of a payment whose outcome was not known, by its
    // reference, and sells or relists the item accordingly.
    async settle(item: string): Promise<void> {
        await this.inTurn(async () => {
            const pending = this.unsettled.get(item);
            if (!pending) {
                return;
            }
            const outcome = await this.payments.outcome(pending.reference);
            this.unsettled.delete(item);
            this.record(item, pending.listing, pending.buyer, outcome);
            await this.transfer(item);
        });
    }

    // Puts a refused item back on sale, or records a paid one as owed to its
    // buyer and its price as owed to the seller.
    private record(item: string, listing: Listing, buyer: string, outcome: 'paid' | 'refused'): void {
        if (outcome === 'refused') {
            this.listings.set(item, listing);
            throw new Error('payment refused');
        }
        this.owed.set(item, buyer);
        this.payouts.set(listing.seller, (this.payouts.get(listing.seller) ?? 0) + listing.price);
    }

    // Transfers an item that was paid for. The transfer to the exchange was
    // anchored before the item was listed, so nobody else can move it while
    // the exchange holds it. A transfer that fails is tried again, and a
    // second try after a transfer that did happen changes nothing:
    // transferAsset returns true when the asset already has that controller.
    deliver(item: string): Promise<void> {
        return this.inTurn(() => this.transfer(item));
    }

    private async transfer(item: string): Promise<void> {
        const buyer = this.owed.get(item);
        if (buyer && await this.keymaster.transferAsset(item, buyer)) {
            this.owed.delete(item);
        }
    }
}

// Compares two secrets in a time that does not depend on where they differ.
function sameSecret(a: string, b: string): boolean {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
}

export default async function exchange({ keymaster, newKeymaster, gatekeeper, log }: Book) {
    // An issuer that checks people's age, for example from an identity
    // document, and issues a credential saying only that they are over 18.
    const issuersWallet = await newKeymaster();
    const issuer = await issuersWallet.createId('Age Check');
    const schema = await issuersWallet.createSchema({
        $schema: 'http://json-schema.org/draft-07/schema#',
        type: 'object',
        properties: { over18: { type: 'boolean' } },
        required: ['over18'],
    });

    // The exchange is paid from a ledger in this run.
    const balances = new Map<string, number>();
    const outcomes = new Map<string, 'paid' | 'refused'>();
    const payments: Payments = {
        async take(from, amount, reference) {
            const known = outcomes.get(reference);
            if (known) {
                return known;
            }
            const balance = balances.get(from) ?? 0;
            const outcome = balance < amount ? 'refused' : 'paid';
            if (outcome === 'paid') {
                balances.set(from, balance - amount);
            }
            outcomes.set(reference, outcome);
            return outcome;
        },
        async outcome(reference) {
            const known = outcomes.get(reference);
            if (!known) {
                throw new Error('no such payment');
            }
            return known;
        },
    };
    const market = await Exchange.create(keymaster, gatekeeper, payments, { schema, issuers: [issuer] });

    const carolsWallet = await newKeymaster();
    const carol = await carolsWallet.createId('Carol');
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    balances.set(alice, 100);
    balances.set(bob, 100);
    const names = new Map([[carol, 'Carol'], [alice, 'Alice'], [bob, 'Bob'], [market.did, 'Exchange']]);

    // Each action is answered with a challenge for it alone, and the secret
    // that came with the challenge.
    const answer = async (wallet: Keymaster, request: Parameters<Exchange['challenge']>[0]) => {
        const { challenge, secret } = await market.challenge(request);
        return [await wallet.createResponse(challenge), secret] as const;
    };
    const attempt = (action: Promise<unknown>, done = 'done') => action.then(() => done, (error: Error) => error.message);

    // Carol makes two items on the chain and transfers them to the exchange.
    // She can list them only once the transfers are anchored.
    const print = await carolsWallet.createAsset({ item: 'Print of "Harbour at dawn", 1 of 10' }, { controller: 'Carol', registry: REGISTRY });
    const wine = await carolsWallet.createAsset({ item: 'Voucher for a case of wine' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(print, market.did);
    await carolsWallet.transferAsset(wine, market.did);
    log('Carol lists the print before the block:', await attempt(market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }))));
    await anchor(gatekeeper);
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: print, price: 40 }));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: wine, price: 60, adultsOnly: true }));
    log('Listed:', market.list().map(({ price, adultsOnly }) => ({ price, adultsOnly })));

    // Alice asks to buy the print. The challenge states the item and price,
    // which her wallet shows her before she answers.
    const { challenge, secret } = await market.challenge({ action: 'buy', item: print });
    log('Alice is asked:', (await alicesWallet.resolveAsset(challenge) as { challenge: { description: string } }).challenge.description);
    const response = await alicesWallet.createResponse(challenge);

    // Her answer is an asset on the node, so anyone can find it, but only
    // her browser holds the secret.
    log('A stranger uses her answer:', await attempt(market.buy(response, 'guessed')));

    // Alice buys the print. It is hers now, and Carol is owed its price.
    await market.buy(response, secret);
    log('The print is held by:', names.get((await gatekeeper.resolveDID(print)).didDocument?.controller ?? ''));

    // Its history shows each controller: Carol made it, the exchange held
    // it, Alice holds it.
    const [versions] = await gatekeeper.resolveVersions([print]);
    log('Held by, version by version:', versions.map(version => names.get(version.didDocument?.controller ?? '')));

    // Bob has no age credential, so he cannot buy the wine.
    const buyWine = async (wallet: Keymaster) => attempt(market.buy(...await answer(wallet, { action: 'buy', item: wine })), 'bought');
    log('Bob buys the wine:', await buyWine(bobsWallet));

    // The issuer checked Bob's age, but his credential is valid only from
    // next week. verifyResponse matches it; the exchange's own date check
    // refuses it.
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await bobsWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(bob, { schema, claims: { over18: true }, validFrom: nextWeek })));
    log('Bob buys the wine with a credential not yet valid:', await buyWine(bobsWallet));

    // Alice holds a credential in force and buys it. The exchange learns only
    // what the credential says: that the issuer found her over 18.
    await alicesWallet.acceptCredential(await issuersWallet.issueCredential(
        await issuersWallet.bindCredential(alice, { schema, claims: { over18: true } })));
    const [held] = await alicesWallet.listCredentials();
    log('What her credential says:', (await alicesWallet.getCredential(held))?.credentialSubject);
    log('Alice buys the wine:', await buyWine(alicesWallet));
    log('The wine is held by:', names.get((await gatekeeper.resolveDID(wine)).didDocument?.controller ?? ''));

    // Alice has spent her 100. A buyer who cannot pay gets nothing, and the
    // item goes back on sale.
    const vase = await carolsWallet.createAsset({ item: 'Glazed vase' }, { controller: 'Carol', registry: REGISTRY });
    await carolsWallet.transferAsset(vase, market.did);
    await anchor(gatekeeper);
    // Someone who did not transfer an item cannot list it.
    log('Bob lists the vase:', await attempt(market.offer(...await answer(bobsWallet, { action: 'offer', item: vase, price: 1 }))));
    await market.offer(...await answer(carolsWallet, { action: 'offer', item: vase, price: 30 }));
    log('Alice buys the vase:', await attempt(market.buy(...await answer(alicesWallet, { action: 'buy', item: vase }))),
        '- still listed:', market.list().some(listing => listing.item === vase));

    // Bob asks to buy the vase at 30, then Carol withdraws it and the
    // exchange gives it back. His answer was for that listing, which is gone.
    const bobsAnswer = await answer(bobsWallet, { action: 'buy', item: vase });
    await market.withdraw(...await answer(carolsWallet, { action: 'withdraw', item: vase }));
    log('The vase is held by:', names.get((await gatekeeper.resolveDID(vase)).didDocument?.controller ?? ''));
    log('Bob buys the vase:', await attempt(market.buy(...bobsAnswer)));

    log('Owed to Carol:', market.payoutOf(carol), 'items owed:', market.owedCount(), 'payments unsettled:', market.unsettledCount());
}
```

*`worked-examples/exchange/exchange.ts`*

Output:

```text
Carol lists the print before the block: the transfer to the exchange is not anchored yet
Listed: [
  {
    "price": 40,
    "adultsOnly": false
  },
  {
    "price": 60,
    "adultsOnly": true
  }
]
Alice is asked: Buy did:cid:…1 for 40 sats
A stranger uses her answer: not an answer to a challenge of this exchange
The print is held by: Alice
Held by, version by version: [
  "Carol",
  "Exchange",
  "Alice"
]
Bob buys the wine: this item is for adults: show a credential that you are over 18
Bob buys the wine with a credential not yet valid: this item is for adults: show a credential that you are over 18
What her credential says: {
  "id": "did:cid:…2",
  "over18": true
}
Alice buys the wine: bought
The wine is held by: Alice
Bob lists the vase: the exchange does not hold this item for you
Alice buys the vase: payment refused - still listed: true
The vase is held by: Carol
Bob buys the vase: not for sale
Owed to Carol: 100 items owed: 0 payments unsettled: 0
```

Holding the items is a choice about whom each side trusts. The buyer trusts the exchange to deliver what it took payment for, and the seller trusts it to pay them and not to give the item away; neither has to trust the other. Without the exchange in the middle, the seller would keep the item and transfer it after being paid, and the buyer would trust the seller to do so. Either way the item's history shows every holder, and anyone can check that the seller held the item before the sale and the buyer holds it after (see Product provenance above). It does not show that the item is what its description says, which only the maker can vouch for.

The buyer's DID is in every credential and every answer, so an exchange can link everything one identity bought, and so can an issuer that sees the credential presented. A buyer who does not want purchases linked to an identity they use elsewhere uses one for buying alone, with its own credential.

A production exchange keeps its listings, the items it owes and what it owes each seller in storage, so that a restart neither forgets a sale nor delivers it twice, and goes through what it owes when it starts. It pays sellers, for example by sending them ecash, and lists items by what their assets say, which the seller wrote and the exchange shows as the seller's description.

## An agent that pays for an API

An AI agent that buys what it needs pays from a wallet of its own, never from its owner's (chapter 11). Here the agent buys forecasts from the paid API above, which serves only agents whose operator it knows: it is started with the credentials it requires, so its challenge asks for a credential of the owner's schema issued by the owner, and `verifyResponse` matches only when the agent presents one that is valid and not revoked. The agent signs in by answering that challenge with its own key, as in chapter 11, and pays each call with `payCashuRequest`. Paying a node's own API by L402 works the same way, through chapter 9's `l402.ts`; the test stack's Drawbridge does not charge, so this example pays an app's API in ecash instead.

The agent checks each payment against its budget before it pays, and counts the payment as spent before anything is awaited, so two payments made at once cannot both fit in what is left. A payment that fails stays counted, because the wallet can fail after setting the ecash aside, and that ecash is not spendable until it is reclaimed. It also refuses a request for more than it pays for one call, and gives `payCashuRequest` that amount as `max`.

```ts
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
```

*`worked-examples/agent/agent.ts`*

Output:

```text
Funded: 12
Forecast for Lisbon: 200
Forecast for Porto: 200
Forecast for Faro: not bought, over budget: spent 10 of 10
The agent's record: [
  {
    "for": "forecast for Lisbon",
    "amount": 5
  },
  {
    "for": "forecast for Porto",
    "amount": 5
  }
]
Left in its wallet: 2
Signing in after the revocation: 401
Returned to the owner: 2
```

The budget is in the agent's configuration, and the agent enforces it, so it holds only as far as the agent's own software does what it should. The limit the owner can rely on is the amount it gives the agent: the agent cannot spend ecash it does not hold. So the owner funds the agent with no more than it is willing to lose, and tops it up as needed. A spending limit could also be a claim in the owner's credential, but that is still a statement that only the agent, or a service that chooses to read it, enforces.

What the owner sees afterwards is the agent's word: its record of what it paid for, and what is left in its wallet. The two agree with what the owner gave it, but neither shows that the forecasts were bought; only the API's own records would, and this API keeps none.

To stop the agent, the owner revokes the credential, and the API refuses to sign the agent in again. A session the agent started before the revocation lasts until it expires, an hour in this API, unless the API checks the credential again at each call. The owner cannot take ecash out of the agent's wallet, since it is the agent's; the agent sends back what is left when told to, and what the owner put at risk is only what it gave.

The example keeps the budget and the record in memory, so a restart forgets what was spent. An agent that keeps running stores them, so that a restart does not give it its whole budget again.

*Memeplex edition (v0.17.0): [did:cid:bagaaieraxdk7k4vf5r32x5uvmtmktrl6mw2owr6lqhqfobgmfkrqem422poa](https://4tress.org/memepool/p/did:cid:bagaaieraxdk7k4vf5r32x5uvmtmktrl6mw2owr6lqhqfobgmfkrqem422poa)*
