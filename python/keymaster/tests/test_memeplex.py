"""The Memeplex operations of a Keymaster: asking for a grant, and publishing,
editing, withdrawing, handing over and continuing objects as the current
identity, under a grant or under its own key.

tests/keymaster/memeplex.test.ts is this file for the TypeScript port, and
both state every refusal in the same words. There the Gatekeeper is a real one
in memory and status is read from a real indexer through Drawbridge. Here the
Gatekeeper is the test double, which anchors what is on the chain registry when
a test calls ``anchor``, and the indexer's answer is what a test sets.
"""

from __future__ import annotations

import base64
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
import json
from typing import Any

import pytest

from keymaster import Keymaster, KeymasterError, MemeplexUnavailableError, UnknownIDError

from .helpers import FakeGatekeeper, FakeWalletStore, run

REGISTRY = "BTC:mainnet"


class Node(FakeGatekeeper):
    """The test double with what the Memeplex operations read: version IDs
    that are CIDs, every version of a DID, blocks that anchor the chain
    registry, and the node's Memeplex indexer."""

    def __init__(self) -> None:
        super().__init__(["local", "hyperswarm", REGISTRY])
        self.block = 0
        # What the indexer answers, by DID; anything else has no publication.
        self.indexer: dict[str, dict[str, Any]] = {}
        self.asked: list[str] = []
        self.texts_added: list[str] = []

    def _record(self, did: str) -> None:
        metadata = self.docs[did]["didDocumentMetadata"]
        digest = hashlib.sha256(f"{did}#{metadata['versionSequence']}".encode()).digest()
        metadata["versionId"] = "b" + base64.b32encode(digest).decode().lower().rstrip("=")
        super()._record(did)

    async def resolve_versions(self, dids: list[str]) -> list[list[dict[str, Any]]]:
        return [[{key: value for key, value in version.items() if key != "didResolutionMetadata"}
                 for version in self.history.get(did, [])] for did in dids]

    async def add_text(self, text: str) -> str:
        self.texts_added.append(text)
        return "b" + base64.b32encode(hashlib.sha256(text.encode()).digest()).decode().lower().rstrip("=")

    async def add_data(self, data: bytes) -> str:
        cid = "b" + base64.b32encode(hashlib.sha256(data).digest()).decode().lower().rstrip("=")
        self.data_blobs[cid] = bytes(data)
        return cid

    def anchor(self, registry: str = REGISTRY) -> None:
        """Anchors in one block every version on a chain registry that is not
        anchored yet, as a mediator does."""
        self.block += 100
        upper_bound = {"height": self.block, "timeISO": f"2026-11-02T00:{self.block // 100:02d}:00.000Z"}
        for did, versions in self.history.items():
            if (self.docs[did].get("didDocumentRegistration") or {}).get("registry") != registry:
                continue
            for version in [*versions, self.docs[did]]:
                metadata = version["didDocumentMetadata"]
                if "upperBound" not in (metadata.get("timestamp") or {}):
                    metadata["timestamp"] = {"chain": registry, "upperBound": dict(upper_bound)}

    async def get_memeplex_publication(self, did: str) -> dict[str, Any]:
        self.asked.append(did)
        return self.indexer.get(did, {"status": 404, "body": {"error": "Not found", "reason": "no-publication"}})


class Bed:
    def __init__(self) -> None:
        self.node = Node()
        self.alice, self.alice_did = self.keymaster("alice")
        self.agent, self.agent_did = self.keymaster("agent")

    def keymaster(self, name: str, node: Any = None) -> tuple[Keymaster, str]:
        made = Keymaster(gatekeeper=node or self.node, wallet_store=FakeWalletStore(), passphrase=name)
        run(made.load_or_create_wallet())
        return made, run(made.create_id(name, {"registry": "hyperswarm"}))

    def grant_for(self, keymaster: Keymaster, **options: Any) -> str:
        """A grant from alice to whoever made the request, as a wallet makes it."""
        made = run(keymaster.memeplex_request_grant("Agent", options))
        return run(self.alice.create_grant(made["link"]))

    def memeplex_of(self, did: str) -> dict[str, Any]:
        return run(self.alice.resolve_did(did))["didDocumentData"]["memeplex"]

    def resolved(self, did: str) -> dict[str, Any]:
        return run(self.alice.resolve_did(did))


@pytest.fixture
def bed(monkeypatch) -> Bed:
    monkeypatch.setenv("PBKDF2_ITERATIONS", "1")
    return Bed()


def refuses(message: str):
    return pytest.raises(KeymasterError, match="^Invalid parameter: " + message)


# Grant requests ------------------------------------------------------------------


def test_a_grant_request_asks_as_the_current_identity_for_the_permitted_registries_the_node_supports(bed):
    made = run(bed.agent.memeplex_request_grant("Agent", {"actions": ["memeplex:post", "memeplex:reply"]}))

    assert made["link"] == f"archon://auth?grant={made['did']}"
    assert made["request"] == {"v": 1, "name": "Agent", "actions": ["memeplex:post", "memeplex:reply"], "registries": [REGISTRY]}
    assert list(made) == ["did", "link", "request"]

    resolved = bed.resolved(made["did"])
    assert resolved["didDocument"]["controller"] == bed.agent_did
    assert resolved["didDocumentData"] == {"memeplexGrantRequest": made["request"]}
    assert resolved["didDocumentRegistration"]["type"] == "asset"
    assert resolved["didDocumentRegistration"]["registry"] == "hyperswarm"
    valid_until = datetime.fromisoformat(resolved["didDocumentRegistration"]["validUntil"].replace("Z", "+00:00"))
    assert valid_until > datetime.now(timezone.utc) + timedelta(minutes=50)

    # The generic grant command answers it.
    grant = run(bed.alice.create_grant(made["link"]))
    assert bed.resolved(grant)["didDocumentData"]["memeplexGrant"] == {"v": 1, "client": bed.agent_did, "request": made["did"], "actions": ["memeplex:post", "memeplex:reply"]}


def test_a_grant_request_refuses_a_registry_memeplex_does_not_permit_an_empty_name_and_an_unknown_action(bed):
    with refuses("registries: one or more of BTC:mainnet, ZEC:mainnet, ETH:mainnet, SOL:mainnet-beta are needed$"):
        run(bed.agent.memeplex_request_grant("Agent", {"registries": ["BTC:signet"]}))
    with refuses("registries: one or more of"):
        run(bed.agent.memeplex_request_grant("Agent", {"registries": []}))
    with refuses("name: the name of the client is needed$"):
        run(bed.agent.memeplex_request_grant(" "))
    with refuses("name: the name of the client is needed$"):
        run(bed.agent.memeplex_request_grant(None))
    with refuses("not a valid grant request: schema$"):
        run(bed.agent.memeplex_request_grant("Agent", {"actions": ["memeplex:shout"]}))
    # An empty list is a list given, as it is in JavaScript.
    with refuses("not a valid grant request: schema$"):
        run(bed.agent.memeplex_request_grant("Agent", {"actions": []}))


def test_a_grant_request_is_refused_when_the_node_supports_none_of_the_permitted_registries(bed):
    bed.node.registries = ["local", "hyperswarm"]

    with refuses("registries: this node supports none of BTC:mainnet, ZEC:mainnet, ETH:mainnet, SOL:mainnet-beta$"):
        run(bed.agent.memeplex_request_grant("Agent"))


# Publishing ------------------------------------------------------------------------

def test_refuses_to_publish_on_a_permitted_registry_the_node_does_not_support(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    bed.node.registries = ["local", "hyperswarm"]

    with refuses(f"this node does not support {REGISTRY}$"):
        run(bed.agent.memeplex_publish({"kind": "post"}, {"registry": REGISTRY, "body": "A body."}))
    with refuses(f"this node does not support {REGISTRY}$"):
        run(bed.agent.memeplex_publish({"kind": "post"}, {"grant": grant, "body": "A body."}))
    assert run(bed.agent.list_assets()) == []



def test_publishes_under_a_grant_to_the_current_identity_for_the_grants_user_once_the_grant_is_anchored(bed):
    grant = bed.grant_for(bed.agent)

    with refuses(f"grant: {grant} is not anchored on {REGISTRY} yet$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Too soon."}, {"grant": grant}))
    bed.node.anchor()

    post = run(bed.agent.memeplex_publish(
        {"kind": "post", "text": "Through an agent.", "author": "did:cid:someone", "v": 9}, {"grant": grant},
    ))
    resolved = bed.resolved(post)

    assert resolved["didDocument"]["controller"] == bed.agent_did
    assert resolved["didDocumentRegistration"]["registry"] == REGISTRY
    assert bed.memeplex_of(post) == {"kind": "post", "text": "Through an agent.", "v": 1, "author": bed.alice_did, "grant": grant}
    assert list(bed.memeplex_of(post)) == ["kind", "text", "author", "v", "grant"]


def test_publishes_under_the_current_identitys_own_key_with_a_body_stored_on_the_node_and_referred_to(bed):
    body = "# An article\n\r\nIts text, in Markdown: ünïcödé."
    article = run(bed.agent.memeplex_publish(
        {"kind": "post", "title": "An article", "summary": "Its summary."}, {"registry": REGISTRY, "body": body},
    ))
    stated = bed.memeplex_of(article)

    assert stated["content"]["type"] == "text/markdown"
    assert stated["content"]["bytes"] == len(body.encode("utf-8"))
    assert {key: stated[key] for key in ("v", "kind", "author", "title")} == {"v": 1, "kind": "post", "author": bed.agent_did, "title": "An article"}
    assert "grant" not in stated
    assert bed.node.texts_added == [body]
    assert bed.resolved(article)["didDocument"]["controller"] == bed.agent_did


def test_states_the_targets_latest_version_in_a_response_that_names_none_and_keeps_the_one_an_edit_does_not_change(bed):
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "A post."}, {"registry": REGISTRY}))
    first = bed.resolved(post)["didDocumentMetadata"]["versionId"]
    reply = run(bed.agent.memeplex_publish({"kind": "reply", "target": post, "text": "A reply."}, {"registry": REGISTRY}))

    assert bed.memeplex_of(reply)["targetVersion"] == first

    assert run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "A post, edited."})) is True
    second = bed.resolved(post)["didDocumentMetadata"]["versionId"]
    assert second != first

    assert run(bed.agent.memeplex_edit(reply, {"kind": "reply", "target": post, "text": "A reply, edited."})) is True
    assert bed.memeplex_of(reply)["text"] == "A reply, edited."
    assert bed.memeplex_of(reply)["targetVersion"] == first

    rating = run(bed.agent.memeplex_publish({"kind": "rating", "target": post, "rating": 4, "min": 1, "max": 5}, {"registry": REGISTRY}))
    assert bed.memeplex_of(rating)["targetVersion"] == second

    given = run(bed.agent.memeplex_publish({"kind": "tag", "target": post, "targetVersion": first, "tag": "old"}, {"registry": REGISTRY}))
    assert bed.memeplex_of(given)["targetVersion"] == first

    with refuses("object.target: the node resolves no version of did:cid:bagaaieranothing$"):
        run(bed.agent.memeplex_publish({"kind": "reply", "target": "did:cid:bagaaieranothing", "text": "To nothing."}, {"registry": REGISTRY}))


def test_refuses_to_publish_as_an_identity_on_the_local_registry_whose_assets_are_created_on_local(bed):
    local = Keymaster(gatekeeper=bed.node, wallet_store=FakeWalletStore(), passphrase="local")
    run(local.load_or_create_wallet())
    run(local.create_id("local", {"registry": "local"}))

    with refuses("the identity is on the local registry, so what it creates is on local, where Memeplex attributes nothing$"):
        run(local.memeplex_publish({"kind": "post"}, {"registry": REGISTRY, "body": "A body."}))
    assert run(local.list_assets()) == []


def test_refuses_what_would_never_be_published_and_stores_no_body_for_it(bed):
    scoped = bed.grant_for(bed.agent, actions=["memeplex:post"])
    reader, _ = bed.keymaster("reader")
    theirs = bed.grant_for(reader)
    bed.node.anchor()
    publish = bed.agent.memeplex_publish

    # A post has its text in `text` or in a body, not both.
    with refuses("not a valid post: schema$"):
        run(publish({"kind": "post", "text": "Text."}, {"registry": REGISTRY, "body": "And a body."}))
    with refuses(r"options.registry: hyperswarm is not a registry an object may be published on \(BTC:mainnet, ZEC:mainnet, ETH:mainnet, SOL:mainnet-beta\)$"):
        run(publish({"kind": "post", "text": "Off chain."}, {"registry": "hyperswarm"}))
    with refuses("options: a grant or a registry is needed, and not both$"):
        run(publish({"kind": "post", "text": "Where?"}))
    with refuses("options: a grant or a registry is needed, and not both$"):
        run(publish({"kind": "post", "text": "Both."}, {"grant": scoped, "registry": REGISTRY}))
    with refuses(f"grant: {scoped} does not allow a reply$"):
        run(publish({"kind": "reply", "target": scoped, "text": "Out of scope."}, {"grant": scoped}))
    with refuses(f"grant: {theirs} is a grant to .+, not to the identity$"):
        run(publish({"kind": "post", "text": "Not mine."}, {"grant": theirs}))
    with refuses(f"grant: {bed.alice_did} is not a Memeplex grant$"):
        run(publish({"kind": "post", "text": "Not a grant."}, {"grant": bed.alice_did}))
    with refuses("grant: a DID or an alias is needed$"):
        run(publish({"kind": "post", "text": "Empty."}, {"grant": ""}))
    with refuses("options.body: a rating has no body$"):
        run(publish({"kind": "rating", "target": scoped, "rating": 1, "min": 1, "max": 5}, {"registry": REGISTRY, "body": "Text."}))
    with refuses("options.body: the text of a post or paper, or the JSON document of a feed or collection, is needed$"):
        run(publish({"kind": "post", "title": "Empty"}, {"registry": REGISTRY, "body": ""}))
    with refuses("not a valid feed: schema"):
        run(publish({"kind": "feed", "title": "Mine"}, {"registry": REGISTRY}))
    with refuses("object: an object with a kind is needed$"):
        run(publish("a post", {"registry": REGISTRY}))
    with pytest.raises(UnknownIDError):
        run(publish({"kind": "post", "text": "Unknown."}, {"grant": "no-such-grant"}))

    assert bed.node.texts_added == []

    assert run(bed.alice.revoke_grant(scoped)) is True
    with refuses(f"grant: {scoped} is revoked$"):
        run(publish({"kind": "post", "text": "Revoked."}, {"grant": scoped}))


def test_refuses_a_grant_on_a_registry_memeplex_does_not_permit(bed):
    bed.node.registries = ["local", "hyperswarm", REGISTRY, "BTC:signet"]
    made = run(bed.agent.memeplex_request_grant("Agent"))
    grant = run(bed.alice.create_grant(made["link"]))
    # A grant moved to another registry still names its creation's.
    bed.node.history[grant][0]["didDocumentRegistration"]["registry"] = "BTC:signet"

    with refuses(f"grant: {grant} is on BTC:signet, which is not a registry an object may be published on$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Elsewhere."}, {"grant": grant}))


# Changing an object --------------------------------------------------------------


def test_edits_and_withdraws_under_the_grant_or_the_key_it_is_held_under(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    granted = run(bed.agent.memeplex_publish({"kind": "post", "text": "Granted."}, {"grant": grant}))
    own = run(bed.agent.memeplex_publish({"kind": "post", "text": "Own."}, {"registry": REGISTRY}))
    bed.node.anchor()

    assert run(bed.agent.memeplex_edit(granted, {"kind": "post", "title": "Granted, edited."}, {"body": "The body."})) is True
    assert run(bed.agent.memeplex_edit(own, {"kind": "post", "text": "Own, edited."})) is True

    edited = bed.memeplex_of(granted)
    assert (edited["author"], edited["grant"], edited["title"], edited["content"]["type"]) == (bed.alice_did, grant, "Granted, edited.", "text/markdown")
    assert bed.memeplex_of(own) == {"kind": "post", "text": "Own, edited.", "v": 1, "author": bed.agent_did}

    assert run(bed.agent.memeplex_withdraw(granted)) is True
    assert run(bed.agent.memeplex_withdraw(own)) is True
    assert bed.resolved(granted)["didDocumentMetadata"]["deactivated"] is True
    assert bed.resolved(own)["didDocumentMetadata"]["deactivated"] is True

    with refuses(f"{own} is not a published object$"):
        run(bed.agent.memeplex_edit(own, {"kind": "post", "text": "Back."}))


def test_publishes_and_edits_the_relations_a_post_or_a_paper_states_and_refuses_a_relation_that_is_not_valid(bed):
    original = run(bed.agent.memeplex_publish({"kind": "post", "text": "An original."}, {"registry": REGISTRY}))
    target_version = bed.resolved(original)["didDocumentMetadata"]["versionId"]
    translation_of = {"relation": "translation-of", "target": original, "targetVersion": target_version}
    uses = {"relation": "uses", "target": original, "targetVersion": target_version}

    translation = run(bed.agent.memeplex_publish({"kind": "post", "text": "Une traduction.", "relations": [translation_of]}, {"registry": REGISTRY}))
    assert bed.memeplex_of(translation)["relations"] == [translation_of]

    assert run(bed.agent.memeplex_edit(translation, {"kind": "post", "text": "Une traduction, revue.", "relations": [translation_of, uses]})) is True
    assert bed.memeplex_of(translation)["relations"] == [translation_of, uses]
    # An edit that does not state the relations removes them, as it does any other field.
    assert run(bed.agent.memeplex_edit(translation, {"kind": "post", "text": "Sans relation."})) is True
    assert "relations" not in bed.memeplex_of(translation)

    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Replaces it.", "relations": [{**uses, "relation": "replaces"}]}, {"registry": REGISTRY}))
    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "No version.", "relations": [{"relation": "uses", "target": original}]}, {"registry": REGISTRY}))
    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_edit(translation, {"kind": "post", "text": "Replaces it.", "relations": [{**uses, "relation": "replaces"}]}))
    with refuses("not a valid reply: schema$"):
        run(bed.agent.memeplex_publish({"kind": "reply", "target": original, "text": "A reply.", "relations": [uses]}, {"registry": REGISTRY}))


def test_publishes_and_edits_the_passage_a_response_names_and_refuses_a_passage_that_is_not_valid(bed):
    original = run(bed.agent.memeplex_publish({"kind": "post", "text": "Every post on Memepool is a DID."}, {"registry": REGISTRY}))
    passage = {"start": 0, "end": 22, "exact": "Every post on Memepool"}
    later = {"start": 26, "end": 31, "exact": "a DID"}

    reply = run(bed.agent.memeplex_publish({"kind": "reply", "target": original, "text": "Every one?", "passage": passage}, {"registry": REGISTRY}))
    assert bed.memeplex_of(reply)["passage"] == passage
    tag = run(bed.agent.memeplex_publish({"kind": "tag", "target": original, "tag": "disputed", "passage": later}, {"registry": REGISTRY}))
    assert bed.memeplex_of(tag)["passage"] == later
    quote = run(bed.agent.memeplex_publish({"kind": "post", "target": original, "text": "This part.", "passage": later}, {"registry": REGISTRY}))
    assert bed.memeplex_of(quote)["passage"] == later

    assert run(bed.agent.memeplex_edit(reply, {"kind": "reply", "target": original, "text": "This one?", "passage": later})) is True
    assert bed.memeplex_of(reply)["passage"] == later
    # An edit that does not name the passage removes it, as it does any other field.
    assert run(bed.agent.memeplex_edit(reply, {"kind": "reply", "target": original, "text": "All of it."})) is True
    assert "passage" not in bed.memeplex_of(reply)

    with refuses("not a valid reply: passage-bounds$"):
        run(bed.agent.memeplex_publish({"kind": "reply", "target": original, "text": "Nothing.", "passage": {**passage, "start": 22}}, {"registry": REGISTRY}))
    with refuses("not a valid rating: schema$"):
        run(bed.agent.memeplex_publish(
            {"kind": "rating", "target": original, "rating": 1, "min": 0, "max": 1, "passage": {"start": 0, "end": 22}}, {"registry": REGISTRY},
        ))
    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "No target.", "passage": passage}, {"registry": REGISTRY}))
    with refuses("not a valid reply: passage-bounds$"):
        run(bed.agent.memeplex_edit(reply, {"kind": "reply", "target": original, "text": "Upside down.", "passage": {**passage, "start": 30}}))


def test_publishes_and_edits_the_users_a_post_mentions_and_refuses_a_mention_that_is_not_a_did(bed):
    mentioned = bed.alice_did
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "Hello.", "mentions": [mentioned]}, {"registry": REGISTRY}))
    assert bed.memeplex_of(post)["mentions"] == [mentioned]

    # An edit that does not state the mentions removes them, as it does any other field.
    assert run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "Hello again."})) is True
    assert "mentions" not in bed.memeplex_of(post)

    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Hello.", "mentions": ["reader@example.org"]}, {"registry": REGISTRY}))
    with refuses("not a valid post: schema$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Hello.", "mentions": [mentioned, mentioned]}, {"registry": REGISTRY}))


def test_an_edit_a_withdrawal_or_a_handover_the_node_refuses_is_false(bed, monkeypatch):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    hers = run(bed.alice.memeplex_publish({"kind": "post", "text": "Hers."}, {"registry": REGISTRY}))

    async def refuse(operation):
        return False

    monkeypatch.setattr(bed.node, "update_did", refuse)
    monkeypatch.setattr(bed.node, "delete_did", refuse)
    assert run(bed.alice.memeplex_edit(hers, {"kind": "post", "text": "Refused."})) is False
    assert run(bed.alice.memeplex_hand_over(hers, grant)) is False
    assert run(bed.alice.memeplex_withdraw(hers)) is False


def test_refuses_an_object_it_does_not_hold_one_held_under_a_grant_to_another_client_and_a_change_to_what_is_fixed(bed):
    reader, reader_did = bed.keymaster("reader")
    theirs = bed.grant_for(reader)
    bed.node.anchor()
    hers = run(bed.alice.memeplex_publish({"kind": "post", "text": "Hers."}, {"registry": REGISTRY}))
    readers = run(reader.memeplex_publish({"kind": "post", "text": "Through a reader."}, {"grant": theirs}))
    mine = run(bed.agent.memeplex_publish({"kind": "post", "text": "Mine."}, {"registry": REGISTRY}))
    reply = run(bed.agent.memeplex_publish({"kind": "reply", "target": mine, "text": "A reply."}, {"registry": REGISTRY}))
    agent = bed.agent

    with refuses(f"{hers} is not held under this identity's own key$"):
        run(agent.memeplex_edit(hers, {"kind": "post", "text": "Taken."}))
    with refuses(f"{hers} is not held under this identity's own key$"):
        run(agent.memeplex_withdraw(hers))
    with refuses(f"{readers} is held by {reader_did} under {theirs}, not by the identity$"):
        run(agent.memeplex_edit(readers, {"kind": "post", "text": "Taken."}))
    with refuses(f"{readers} is held by {reader_did} under {theirs}"):
        run(agent.memeplex_withdraw(readers))
    with refuses("an edit cannot change an object's kind$"):
        run(agent.memeplex_edit(mine, {"kind": "reply", "target": hers, "text": "A reply instead."}))
    with refuses("an edit cannot change an object's target$"):
        run(agent.memeplex_edit(reply, {"kind": "reply", "target": hers, "text": "Moved."}))
    with refuses(f"{theirs} is not a published object$"):
        run(agent.memeplex_edit(theirs, {"kind": "post", "text": "A grant."}))
    with refuses("not a valid post: schema$"):
        run(agent.memeplex_edit(mine, {"kind": "post"}))
    with refuses("did: a DID or an alias is needed$"):
        run(agent.memeplex_edit("", {"kind": "post", "text": "Nothing."}))


def test_an_edit_under_a_grant_cannot_change_the_objects_author(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "Granted."}, {"grant": grant}))
    bed.node.history[post][0]["didDocumentData"]["memeplex"]["author"] = "did:cid:someone"

    with refuses("an edit cannot change an object's author$"):
        run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "Edited."}))


def test_hands_an_object_to_its_author_who_then_changes_it_and_from_the_authors_own_key_to_a_grants_client(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "Through an agent."}, {"grant": grant}))
    bed.node.anchor()

    with refuses(f"{post} is held by {bed.agent_did} under {grant}, not by the identity$"):
        run(bed.alice.memeplex_edit(post, {"kind": "post", "text": "Not yet hers."}))
    assert run(bed.agent.memeplex_hand_over(post)) is True
    bed.node.anchor()

    assert bed.resolved(post)["didDocument"]["controller"] == bed.alice_did
    assert "grant" not in bed.memeplex_of(post)
    assert run(bed.alice.memeplex_edit(post, {"kind": "post", "text": "Edited by its author."})) is True
    assert bed.memeplex_of(post)["text"] == "Edited by its author."
    with refuses(f"{post} is not held under this identity's own key$"):
        run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "Not the agent's."}))

    # The author hands what they publish under their own key to the agent.
    hers = run(bed.alice.memeplex_publish({"kind": "post", "text": "Her own."}, {"registry": REGISTRY}))
    bed.node.anchor()
    assert run(bed.alice.memeplex_hand_over(hers, grant)) is True
    bed.node.anchor()
    assert bed.resolved(hers)["didDocument"]["controller"] == bed.agent_did
    assert run(bed.agent.memeplex_edit(hers, {"kind": "post", "text": "Her own, edited by the agent."})) is True
    assert bed.memeplex_of(hers) == {"kind": "post", "text": "Her own, edited by the agent.", "v": 1, "author": bed.alice_did, "grant": grant}


def test_refuses_a_handover_to_a_grant_that_is_not_from_the_author_is_not_anchored_or_to_the_holder_it_has(bed):
    grant = bed.grant_for(bed.agent)
    mallory, _ = bed.keymaster("mallory")
    link = run(bed.agent.memeplex_request_grant("Agent"))["link"]
    forged = run(mallory.create_grant(link))
    bed.node.anchor()
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "Through an agent."}, {"grant": grant}))
    bed.node.anchor()
    waiting = run(bed.alice.create_grant(link))

    with refuses(f"{forged} is not a grant from the object's author$"):
        run(bed.agent.memeplex_hand_over(post, forged))
    with refuses(f"grant: {waiting} is not anchored on {REGISTRY} yet$"):
        run(bed.agent.memeplex_hand_over(post, waiting))
    with refuses(f"{post} is held by {bed.agent_did} under {grant} already$"):
        run(bed.agent.memeplex_hand_over(post, grant))
    with refuses(f"{post} is not held by this client$"):
        run(bed.alice.memeplex_hand_over(post))


def test_refuses_a_handover_of_what_is_held_under_the_authors_own_key_to_the_author(bed):
    own = run(bed.agent.memeplex_publish({"kind": "post", "text": "Own."}, {"registry": REGISTRY}))

    with refuses(f"{own} is held by {bed.agent_did} under no grant already$"):
        run(bed.agent.memeplex_hand_over(own))


# Acting as a named identity ------------------------------------------------------------


def test_acts_as_the_identity_named_in_each_operation_and_leaves_the_current_identity_as_it_was(bed):
    second = run(bed.agent.create_id("second", {"registry": "hyperswarm"}))
    run(bed.agent.set_current_id("agent"))

    made = run(bed.agent.memeplex_request_grant("Second", {"identity": "second"}))
    assert bed.resolved(made["did"])["didDocument"]["controller"] == second
    grant = run(bed.alice.create_grant(made["link"]))
    bed.node.anchor()

    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "As the second identity."}, {"grant": grant, "identity": "second"}))
    assert bed.resolved(post)["didDocument"]["controller"] == second
    assert run(bed.agent.get_current_id()) == "agent"
    bed.node.anchor()

    with refuses(f"{post} is held by {second} under {grant}, not by the identity$"):
        run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "As the current identity."}))
    assert run(bed.agent.memeplex_edit(post, {"kind": "post", "text": "Edited."}, {"identity": second})) is True
    bed.node.anchor()
    assert run(bed.agent.memeplex_withdraw(post, {"identity": "second"})) is True

    handed = run(bed.agent.memeplex_publish({"kind": "post", "text": "To hand over."}, {"grant": grant, "identity": "second"}))
    bed.node.anchor()
    with refuses(f"{handed} is not held by this client$"):
        run(bed.agent.memeplex_hand_over(handed))
    assert run(bed.agent.memeplex_hand_over(handed, None, {"identity": "second"})) is True
    bed.node.anchor()
    assert bed.resolved(handed)["didDocument"]["controller"] == bed.alice_did

    own = run(bed.agent.memeplex_publish({"kind": "post", "text": "Its own."}, {"registry": REGISTRY, "identity": "second"}))
    assert bed.memeplex_of(own)["author"] == second
    bed.node.anchor()
    continued = run(bed.agent.memeplex_continue(own, {"identity": "second", "changes": {"text": "Continued."}}))
    assert bed.memeplex_of(continued)["author"] == second
    assert bed.memeplex_of(continued)["continues"] == own
    assert run(bed.agent.get_current_id()) == "agent"


def test_refuses_an_identity_that_is_not_in_the_wallet_or_is_not_a_name(bed):
    with pytest.raises(UnknownIDError):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "Nobody."}, {"registry": REGISTRY, "identity": "nobody"}))
    with refuses("options.identity: the name or DID of an identity in the wallet is needed$"):
        run(bed.agent.memeplex_withdraw("did:cid:x", {"identity": ""}))
    with refuses("options.identity"):
        run(bed.agent.memeplex_request_grant("Agent", {"identity": ["second"]}))


# Continuing a publication ------------------------------------------------------------


def version_of(bed: Bed, did: str) -> str:
    return bed.resolved(did)["didDocumentMetadata"]["versionId"]


def test_continues_under_a_grant_for_the_author_with_the_fields_changed(bed):
    grant = bed.grant_for(bed.agent)
    post = run(bed.alice.memeplex_publish({"kind": "post", "title": "A title", "text": "First."}, {"registry": REGISTRY}))
    bed.node.anchor()
    version = version_of(bed, post)

    continued = run(bed.agent.memeplex_continue(post, {"grant": grant, "changes": {"title": None, "text": "Continued by the agent."}}))
    resolved = bed.resolved(continued)

    assert resolved["didDocument"]["controller"] == bed.agent_did
    assert resolved["didDocumentRegistration"]["registry"] == REGISTRY
    assert bed.memeplex_of(continued) == {
        "kind": "post", "text": "Continued by the agent.", "continues": post, "continuesVersion": version,
        "v": 1, "author": bed.alice_did, "grant": grant,
    }
    assert list(bed.memeplex_of(continued)) == ["kind", "text", "author", "continues", "continuesVersion", "v", "grant"]

    # The agent holds the continuation, and edits it as it edits anything it holds.
    assert run(bed.agent.memeplex_edit(continued, {"kind": "post", "text": "Edited by the agent."})) is True
    assert bed.memeplex_of(continued)["continues"] == post


def test_continues_under_the_authors_own_key_with_a_body_stored_on_the_node(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    post = run(bed.agent.memeplex_publish({"kind": "post", "title": "An article"}, {"grant": grant, "body": "Its body."}))
    bed.node.anchor()
    version = version_of(bed, post)
    unheld = {key: value for key, value in bed.memeplex_of(post).items() if key != "grant"}

    mine = run(bed.alice.memeplex_continue(post))
    assert bed.memeplex_of(mine) == {**unheld, "continues": post, "continuesVersion": version}
    assert bed.resolved(mine)["didDocument"]["controller"] == bed.alice_did
    bed.node.anchor()

    again = run(bed.alice.memeplex_continue(mine, {"body": "Its body, again."}))
    stated = bed.memeplex_of(again)
    assert stated["title"] == "An article"
    assert (stated["continues"], stated["continuesVersion"]) == (mine, version_of(bed, mine))
    assert stated["content"]["type"] == "text/markdown"
    assert stated["content"]["bytes"] == 16
    assert bed.node.texts_added == ["Its body.", "Its body, again."]


def test_continuing_keeps_a_null_field_of_the_version_and_removes_a_field_the_changes_set_to_null(bed):
    post = run(bed.alice.memeplex_publish({"kind": "post", "title": "A title", "text": "First.", "x": None}, {"registry": REGISTRY}))
    bed.node.anchor()
    assert bed.memeplex_of(post)["x"] is None
    version = version_of(bed, post)

    kept = run(bed.alice.memeplex_continue(post, {"changes": {"text": "Kept."}}))
    assert bed.memeplex_of(kept) == {
        "kind": "post", "title": "A title", "text": "Kept.", "x": None, "v": 1, "author": bed.alice_did,
        "continues": post, "continuesVersion": version,
    }

    removed = run(bed.alice.memeplex_continue(post, {"changes": {"x": None, "title": None}}))
    assert bed.memeplex_of(removed) == {
        "kind": "post", "text": "First.", "v": 1, "author": bed.alice_did, "continues": post, "continuesVersion": version,
    }


def test_continues_an_earlier_version_and_a_withdrawn_object_from_the_version_before_its_deletion(bed):
    post = run(bed.alice.memeplex_publish({"kind": "post", "text": "First."}, {"registry": REGISTRY}))
    bed.node.anchor()
    first = version_of(bed, post)
    assert run(bed.alice.memeplex_edit(post, {"kind": "post", "text": "Second."})) is True
    bed.node.anchor()
    second = version_of(bed, post)

    earlier = run(bed.alice.memeplex_continue(post, {"versionId": first}))
    assert bed.memeplex_of(earlier)["text"] == "First."
    assert bed.memeplex_of(earlier)["continuesVersion"] == first

    # Whether the object is the head of its publication is not checked.
    latest = run(bed.alice.memeplex_continue(post))
    assert (bed.memeplex_of(latest)["text"], bed.memeplex_of(latest)["continuesVersion"]) == ("Second.", second)

    withdrawn = run(bed.alice.memeplex_publish({"kind": "post", "text": "Withdrawn."}, {"registry": REGISTRY}))
    bed.node.anchor()
    before = version_of(bed, withdrawn)
    assert run(bed.alice.memeplex_withdraw(withdrawn)) is True
    bed.node.anchor()

    back = run(bed.alice.memeplex_continue(withdrawn, {"changes": {"text": "Back."}}))
    assert (bed.memeplex_of(back)["text"], bed.memeplex_of(back)["continues"], bed.memeplex_of(back)["continuesVersion"]) == ("Back.", withdrawn, before)


def test_continuing_refuses_a_version_that_cannot_be_continued_a_change_to_what_is_fixed_and_an_object_that_is_not_the_identitys(bed):
    post = run(bed.alice.memeplex_publish({"kind": "post", "text": "Hers."}, {"registry": REGISTRY}))
    reply = run(bed.alice.memeplex_publish({"kind": "reply", "target": post, "text": "Her reply."}, {"registry": REGISTRY}))
    off_chain = run(bed.alice.create_asset(
        {"memeplex": {"v": 1, "kind": "post", "author": bed.alice_did, "text": "Off chain."}}, {"registry": "hyperswarm"},
    ))
    gone = run(bed.alice.memeplex_publish({"kind": "post", "text": "Gone."}, {"registry": REGISTRY}))
    bed.node.anchor()
    assert run(bed.alice.memeplex_withdraw(gone)) is True
    bed.node.anchor()
    deletion = version_of(bed, gone)
    nothing = "bagaaieranothing"
    alice = bed.alice

    with refuses(f"{deletion} is the deletion of {gone}$"):
        run(alice.memeplex_continue(gone, {"versionId": deletion}))
    with refuses(f"{nothing} is not a version of {post}$"):
        run(alice.memeplex_continue(post, {"versionId": nothing}))
    with refuses(f"{bed.alice_did} is not a valid Memeplex object at "):
        run(alice.memeplex_continue(bed.alice_did))
    with refuses("a continuation cannot change a publication's kind$"):
        run(alice.memeplex_continue(post, {"changes": {"kind": "reply", "target": post}}))
    with refuses("a continuation cannot change a publication's author$"):
        run(alice.memeplex_continue(post, {"changes": {"author": bed.agent_did}}))
    with refuses("a continuation cannot change a publication's target$"):
        run(alice.memeplex_continue(reply, {"changes": {"target": reply}}))
    with refuses("not a valid post: schema$"):
        run(alice.memeplex_continue(post, {"changes": {"text": None}}))
    with refuses("not a valid post: schema$"):
        run(alice.memeplex_continue(post, {"body": "And a body."}))
    with refuses("hyperswarm is not a registry an object may be published on$"):
        run(alice.memeplex_continue(off_chain))
    with refuses(f"{post} is not a publication of this identity's$"):
        run(bed.agent.memeplex_continue(post))
    with refuses("options.versionId: a version ID is needed$"):
        run(alice.memeplex_continue(post, {"versionId": 7}))
    with refuses("options.changes: an object of fields is needed$"):
        run(alice.memeplex_continue(post, {"changes": "Text."}))
    with refuses("did: a DID or an alias is needed$"):
        run(alice.memeplex_continue(""))

    assert bed.node.texts_added == []
    assert run(bed.agent.list_assets()) == []
    assert len(run(bed.alice.list_assets())) == 3


def test_continuing_refuses_a_grant_not_to_the_identity_not_from_the_author_revoked_not_anchored_elsewhere_or_too_narrow(bed):
    grant = bed.grant_for(bed.agent)
    scoped = bed.grant_for(bed.agent, actions=["memeplex:reply"])
    revoked = bed.grant_for(bed.agent)
    reader, _ = bed.keymaster("reader")
    theirs = bed.grant_for(reader)
    mallory, _ = bed.keymaster("mallory")
    link = run(bed.agent.memeplex_request_grant("Agent"))["link"]
    forged = run(mallory.create_grant(link))
    bed.node.anchor()
    assert run(bed.alice.revoke_grant(revoked)) is True
    post = run(bed.alice.memeplex_publish({"kind": "post", "text": "Hers."}, {"registry": REGISTRY}))
    bed.node.anchor()
    waiting = run(bed.alice.create_grant(link))

    # A grant on another permitted registry.
    bed.node.registries.append("ZEC:mainnet")
    elsewhere = run(bed.alice.create_grant(run(bed.agent.memeplex_request_grant("Agent", {"registries": ["ZEC:mainnet"]}))["link"]))
    bed.node.anchor("ZEC:mainnet")
    agent = bed.agent

    with refuses(f"grant: {theirs} is a grant to .+, not to the identity$"):
        run(agent.memeplex_continue(post, {"grant": theirs}))
    with refuses(f"{forged} is not a grant from the publication's author$"):
        run(agent.memeplex_continue(post, {"grant": forged}))
    with refuses(f"grant: {revoked} is revoked$"):
        run(agent.memeplex_continue(post, {"grant": revoked}))
    with refuses(f"grant: {waiting} is not anchored on {REGISTRY} yet$"):
        run(agent.memeplex_continue(post, {"grant": waiting}))
    with refuses(f"{elsewhere} is not on the publication's registry$"):
        run(agent.memeplex_continue(post, {"grant": elsewhere}))
    with refuses("the grant does not allow a post$"):
        run(agent.memeplex_continue(post, {"grant": scoped}))
    with refuses(f"grant: {bed.alice_did} is not a Memeplex grant$"):
        run(agent.memeplex_continue(post, {"grant": bed.alice_did}))

    assert run(agent.memeplex_continue(post, {"grant": grant})).startswith("did:")


def test_continuing_refuses_an_object_on_a_registry_the_node_does_not_support_and_stores_no_body_for_it(bed):
    post = run(bed.alice.memeplex_publish({"kind": "post", "title": "An article"}, {"registry": REGISTRY, "body": "Its body."}))
    bed.node.anchor()
    bed.node.registries = ["local", "hyperswarm"]

    with refuses(f"this node does not support {REGISTRY}$"):
        run(bed.alice.memeplex_continue(post, {"body": "A new body."}))
    assert bed.node.texts_added == ["Its body."]


# Status --------------------------------------------------------------------------------


PUBLICATION = {"state": "published", "versions": [{"outcome": "attributed", "type": "create"}], "current": 0}


def test_status_is_what_the_indexer_reports_and_none_for_what_it_has_no_attributed_publication_of(bed):
    post = run(bed.agent.memeplex_publish({"kind": "post", "text": "Waiting."}, {"registry": REGISTRY}))
    run(bed.agent.add_alias("waiting", post))

    assert run(bed.agent.memeplex_status(post)) is None
    bed.node.indexer[post] = {"status": 200, "body": {**PUBLICATION, "did": post}}
    assert run(bed.agent.memeplex_status("waiting")) == {**PUBLICATION, "did": post}
    assert bed.node.asked == [post, post]

    with pytest.raises(UnknownIDError):
        run(bed.agent.memeplex_status("no-such-name"))


def test_status_reports_the_chain_of_a_continued_publication_and_why_a_continuation_does_not_count(bed):
    post = run(bed.alice.memeplex_publish({"kind": "post", "text": "First."}, {"registry": REGISTRY}))
    bed.node.anchor()
    continued = run(bed.alice.memeplex_continue(post))
    other = run(bed.alice.memeplex_continue(post))
    chained = {**PUBLICATION, "did": post, "chain": [post, continued], "head": continued}
    bed.node.indexer[post] = bed.node.indexer[continued] = {"status": 200, "body": chained}
    bed.node.indexer[other] = {
        "status": 404, "body": {"error": "no attributed publication", "reason": "no-publication", "continuation": "not-successor"},
    }

    assert run(bed.agent.memeplex_status(post)) == chained
    assert run(bed.agent.memeplex_status(continued)) == chained
    assert run(bed.agent.memeplex_status(other)) == {"state": "none", "did": other, "continuation": "not-successor"}


CHAPTER = "did:cid:bagaaierachapteroneaaaaaaaaaaaaaaaaaaaaaaaaa"
FOLLOWED = "did:cid:bagaaierafollowedaaaaaaaaaaaaaaaaaaaaaaaaaa"


def compact(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"))


def test_a_collection_is_published_edited_and_continued_with_its_json_document_as_the_body(bed):
    document = compact({"collection": 1, "entries": [{"title": "Part 1", "entries": [{"did": CHAPTER}]}]})
    book = run(bed.agent.memeplex_publish({"kind": "collection", "title": "A book"}, {"registry": REGISTRY, "body": document}))
    content = bed.memeplex_of(book)["content"]

    assert content["type"] == "application/json"
    assert content["bytes"] == len(document.encode("utf-8"))
    assert bed.node.texts_added == [document]
    bed.node.anchor()

    renamed = compact({"collection": 1, "entries": [{"did": CHAPTER, "title": "Chapter 1"}], "text": "# A book"})
    assert run(bed.agent.memeplex_edit(book, {"kind": "collection", "title": "A book, renamed"}, {"body": renamed})) is True
    assert bed.memeplex_of(book)["title"] == "A book, renamed"
    assert bed.node.texts_added[-1] == renamed

    hers = run(bed.alice.memeplex_publish({"kind": "collection", "title": "Her book"}, {"registry": REGISTRY, "body": document}))
    bed.node.anchor()
    kept = run(bed.alice.memeplex_continue(hers))
    replaced = run(bed.alice.memeplex_continue(hers, {"body": renamed}))

    assert bed.memeplex_of(kept)["content"] == bed.memeplex_of(hers)["content"]
    assert bed.memeplex_of(replaced)["content"]["cid"] != bed.memeplex_of(hers)["content"]["cid"]
    assert bed.node.texts_added[-1] == renamed

    shown = {**PUBLICATION, "did": book, "memeplex": {"kind": "collection", "title": "A book, renamed"}, "related": [], "publishedIn": []}
    bed.node.indexer[book] = {"status": 200, "body": shown}
    assert run(bed.agent.memeplex_status(book)) == shown


def test_a_feed_is_published_with_its_document_as_the_body(bed):
    document = compact({"feed": 1, "title": "Reading", "follows": [FOLLOWED], "hides": [], "labellers": [], "hideLabels": ["spam"]})
    feed = run(bed.agent.memeplex_publish({"kind": "feed", "title": "Reading"}, {"registry": REGISTRY, "body": document}))

    assert bed.memeplex_of(feed)["content"]["type"] == "application/json"
    assert bed.node.texts_added == [document]


def test_a_document_that_breaks_a_rule_of_its_kind_is_refused_and_nothing_is_stored(bed):
    publish = bed.agent.memeplex_publish

    with refuses("options.body: a collection's document is JSON$"):
        run(publish({"kind": "collection", "title": "A book"}, {"registry": REGISTRY, "body": "Chapters."}))
    with refuses("options.body: a heading, an entry without a `did`, has a `title` and entries under it$"):
        run(publish({"kind": "collection", "title": "A book"}, {"registry": REGISTRY, "body": compact({"collection": 1, "entries": [{"title": "Empty"}]})}))
    with refuses("options.body: `feed` is the version of the document, 1$"):
        run(publish({"kind": "feed", "title": "Reading"}, {"registry": REGISTRY, "body": compact({"feed": True})}))
    with refuses("options.body: `follows` is a list of DIDs$"):
        run(publish({"kind": "feed", "title": "Reading"}, {"registry": REGISTRY, "body": compact(
            {"feed": 1, "title": "Reading", "follows": ["alice"], "hides": [], "labellers": [], "hideLabels": []})}))
    with refuses("options.body: a tag has no body$"):
        run(publish({"kind": "tag", "target": CHAPTER, "targetVersion": "bagaaieraversionaaaaaaaaaaaaaa", "tag": "x"}, {"registry": REGISTRY, "body": "{}"}))
    with refuses("options.body: the text of a post or paper, or the JSON document of a feed or collection, is needed$"):
        run(publish({"kind": "collection", "title": "A book"}, {"registry": REGISTRY, "body": 7}))

    assert bed.node.texts_added == []
    assert run(bed.agent.list_assets()) == []


@pytest.mark.parametrize("answer, error", [
    ({"status": 501, "body": {"error": "no indexer"}}, MemeplexUnavailableError("this node runs no Memeplex indexer")),
    ({"status": 404, "body": "<html>Cannot GET</html>"}, MemeplexUnavailableError(
        "this node serves no Memeplex indexer at /memeplex: its Gatekeeper connection is not Drawbridge,"
        " or its Drawbridge does not have the mount")),
    ({"status": 404, "body": {"error": "Not found"}}, MemeplexUnavailableError(
        "this node serves no Memeplex indexer at /memeplex: its Gatekeeper connection is not Drawbridge,"
        " or its Drawbridge does not have the mount")),
    ({"status": 502, "body": {"error": "Bad gateway"}}, MemeplexUnavailableError("the node's Memeplex indexer did not answer")),
    ({"status": 504, "body": ""}, MemeplexUnavailableError("the node's Memeplex indexer did not answer")),
    ({"status": 503, "body": {"error": "the index is still being built"}},
     MemeplexUnavailableError("the node's Memeplex indexer is not ready: the index is still being built")),
    ({"status": 503, "body": {}}, MemeplexUnavailableError("the node's Memeplex indexer is not ready")),
    ({"status": 429, "body": {"error": "Too many requests"}},
     KeymasterError("Keymaster: the node's Memeplex indexer answered 429: Too many requests")),
    ({"status": 200, "body": {"publication": {}}},
     KeymasterError("Keymaster: the node's Memeplex indexer answered with something that is not a publication")),
])
def test_status_tells_what_kept_the_indexer_from_answering(bed, answer, error):
    bed.node.indexer[bed.agent_did] = answer

    with pytest.raises(type(error)) as raised:
        run(bed.agent.memeplex_status(bed.agent_did))
    assert str(raised.value) == str(error)


def test_status_tells_a_gatekeeper_connection_that_is_not_drawbridge(bed):
    plain = FakeGatekeeper(["local", "hyperswarm", REGISTRY])
    keymaster, did = bed.keymaster("plain", plain)

    with pytest.raises(MemeplexUnavailableError) as raised:
        run(keymaster.memeplex_status(did))
    assert str(raised.value) == (
        "Memeplex indexer unavailable: the Gatekeeper connection is not Drawbridge, which serves the node's Memeplex indexer"
    )


def test_an_edit_of_a_continuation_keeps_what_it_continues_and_refuses_a_change_to_it(bed):
    grant = bed.grant_for(bed.agent)
    bed.node.anchor()
    first = run(bed.alice.memeplex_publish({"kind": "post", "text": "First."}, {"registry": REGISTRY}))
    other = run(bed.alice.memeplex_publish({"kind": "post", "text": "Other."}, {"registry": REGISTRY}))
    bed.node.anchor()
    version = bed.resolved(first)["didDocumentMetadata"]["versionId"]
    other_version = bed.resolved(other)["didDocumentMetadata"]["versionId"]
    continues = {"continues": first, "continuesVersion": version}
    own = run(bed.alice.memeplex_publish({"kind": "post", "text": "Continued.", **continues}, {"registry": REGISTRY}))
    granted = run(bed.agent.memeplex_publish({"kind": "post", "text": "Continued by an agent.", **continues}, {"grant": grant}))

    for keymaster, did in ((bed.alice, own), (bed.agent, granted)):
        assert run(keymaster.memeplex_edit(did, {"kind": "post", "text": "Edited."})) is True
        assert bed.memeplex_of(did) == {**bed.memeplex_of(did), "text": "Edited.", **continues}
        with refuses("an edit cannot change an object's continuesVersion$"):
            run(keymaster.memeplex_edit(did, {"kind": "post", "text": "Moved.", "continues": first, "continuesVersion": other_version}))
        with refuses("an edit cannot change an object's continues$"):
            run(keymaster.memeplex_edit(did, {"kind": "post", "text": "Moved.", "continues": other, "continuesVersion": other_version}))


PDF = b"%PDF-1.7\n1 0 obj\n<< >>\nendobj\n"
LATEX = "\\documentclass{article}\n\\begin{document}Café\\end{document}\n".encode()


def _b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def _paper(bed) -> dict:
    return {"kind": "paper", "title": "A paper", "summary": "Its abstract.", "authors": [bed.agent_did]}


def test_a_papers_pdf_and_source_are_stored_from_base64_and_replaced_by_an_edit_and_a_continuation(bed):
    did = run(bed.agent.memeplex_publish(_paper(bed), {"registry": REGISTRY, "body": "The text.", "pdf": _b64(PDF), "source": _b64(LATEX)}))
    stated = bed.memeplex_of(did)

    assert {k: v for k, v in stated["pdf"].items() if k != "cid"} == {"type": "application/pdf", "bytes": len(PDF)}
    assert {k: v for k, v in stated["source"].items() if k != "cid"} == {"type": "application/x-tex", "bytes": len(LATEX)}
    assert run(bed.node.get_data(stated["pdf"]["cid"])) == PDF
    assert run(bed.node.get_data(stated["source"]["cid"])) == LATEX
    bed.node.anchor()

    revised = b"%PDF-1.7\n% revised\n"
    assert run(bed.agent.memeplex_edit(did, {**_paper(bed), "content": stated["content"], "source": stated["source"]}, {"pdf": _b64(revised)})) is True
    edited = bed.memeplex_of(did)
    assert run(bed.node.get_data(edited["pdf"]["cid"])) == revised
    assert edited["source"] == stated["source"]
    bed.node.anchor()

    archive = gzip.compress(LATEX)
    continued = run(bed.agent.memeplex_continue(did, {"source": _b64(archive)}))
    its = bed.memeplex_of(continued)
    assert {k: v for k, v in its["source"].items() if k != "cid"} == {"type": "application/gzip", "bytes": len(archive)}
    assert its["pdf"] == edited["pdf"]


def test_a_paper_file_that_is_not_what_it_is_given_as_is_refused_and_nothing_is_stored(bed):
    def publish(options):
        return run(bed.agent.memeplex_publish(_paper(bed), {"registry": REGISTRY, "body": "The text.", **options}))

    with refuses("options.pdf: not a PDF$"):
        publish({"pdf": _b64(LATEX)})
    with refuses("options.source: a source is LaTeX, or a gzip archive$"):
        publish({"source": _b64(PDF)})
    with refuses("options.source: a source is LaTeX, or a gzip archive$"):
        publish({"source": _b64(b"\\\x00")})
    for bad in ["not base64!", "JVBERi0", ""]:
        with refuses("options.pdf: the file's bytes in base64 are needed$"):
            publish({"pdf": bad})
    with refuses("options.pdf: a post has no PDF$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "A post."}, {"registry": REGISTRY, "pdf": _b64(PDF)}))
    with refuses("options.source: a post has no source$"):
        run(bed.agent.memeplex_publish({"kind": "post", "text": "A post."}, {"registry": REGISTRY, "source": _b64(LATEX)}))
    with pytest.raises(Exception):
        run(bed.agent.memeplex_publish({"kind": "paper", "title": "A paper", "summary": "Its abstract."}, {"registry": REGISTRY, "body": "The text.", "pdf": _b64(PDF)}))

    assert bed.node.texts_added == []
    assert bed.node.data_blobs == {}
    assert run(bed.agent.list_assets()) == []
