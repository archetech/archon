from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from keymaster import KeymasterError, UnknownIDError, nip44
from keymaster.crypto import (
    generate_jwk_pair,
    hash_message,
    jwk_to_nsec,
    jwk_to_nostr,
    nsec_to_jwk,
    private_key_to_jwk_pair,
    sign_schnorr,
    verify_schnorr,
)

from .helpers import run

NIP06_NSEC = json.loads((Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "nostr-key-vectors.json").read_text())["vectors"][0]["nsec"]


def test_nostr_crypto_helpers_round_trip_and_signing():
    keypair = generate_jwk_pair()

    nostr = jwk_to_nostr(keypair["publicJwk"])
    nsec = jwk_to_nsec(keypair["privateJwk"])
    decoded = nsec_to_jwk(nsec)
    msg_hash = hash_message("test message")
    sig = sign_schnorr(msg_hash, keypair["privateJwk"])

    assert nostr["npub"].startswith("npub1")
    assert jwk_to_nostr(decoded["publicJwk"]) == nostr
    assert nsec.startswith("nsec1")
    assert verify_schnorr(msg_hash, sig, nostr["pubkey"]) is True


def test_add_and_remove_nostr_updates_wallet_and_did_document(testbed):
    did = run(testbed.keymaster.create_id("Bob"))

    nostr = run(testbed.keymaster.add_nostr())

    assert nostr["npub"].startswith("npub1")
    assert len(nostr["pubkey"]) == 64
    assert run(testbed.keymaster.resolve_did(did))["didDocumentData"]["nostr"] == nostr
    assert run(testbed.keymaster.load_wallet())["ids"]["Bob"]["nostr"]["nsec"].startswith("nsec1")
    assert run(testbed.keymaster.export_nsec()).startswith("nsec1")

    assert run(testbed.keymaster.remove_nostr()) is True
    assert "nostr" not in run(testbed.keymaster.resolve_did(did))["didDocumentData"]
    assert "nostr" not in run(testbed.keymaster.load_wallet())["ids"]["Bob"]


def test_add_nostr_supports_named_ids_and_produces_distinct_keys(testbed):
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.create_id("Bob"))

    alice_nostr = run(testbed.keymaster.add_nostr("Alice"))
    bob_nostr = run(testbed.keymaster.add_nostr())

    assert alice_nostr["pubkey"] != bob_nostr["pubkey"]
    assert run(testbed.keymaster.export_nsec("Alice")).startswith("nsec1")
    assert run(testbed.keymaster.resolve_did("Alice"))["didDocumentData"]["nostr"] == alice_nostr


def test_add_nostr_keeps_an_existing_nostr_key(testbed):
    run(testbed.keymaster.create_id("Bob"))
    imported = run(testbed.keymaster.import_nostr(NIP06_NSEC))

    assert run(testbed.keymaster.add_nostr()) == imported
    assert run(testbed.keymaster.export_nsec()) == NIP06_NSEC


def test_nostr_key_is_not_the_signing_key_and_is_required_for_export(testbed):
    run(testbed.keymaster.create_id("Bob"))

    with pytest.raises(KeymasterError, match="Invalid parameter: no Nostr key"):
        run(testbed.keymaster.export_nsec())

    run(testbed.keymaster.add_nostr())
    nsec = run(testbed.keymaster.export_nsec())
    signing = run(testbed.keymaster.fetch_key_pair())
    assert nsec != jwk_to_nsec(signing["privateJwk"])

    run(testbed.keymaster.remove_nostr())
    run(testbed.keymaster.add_nostr())
    assert run(testbed.keymaster.export_nsec()) == nsec

    run(testbed.keymaster.remove_nostr())
    with pytest.raises(KeymasterError, match="Invalid parameter: no Nostr key"):
        run(testbed.keymaster.export_nsec())


def test_nostr_key_is_the_nip06_key_of_the_recovery_phrase(testbed):
    path = Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "nostr-key-vectors.json"
    vectors = json.loads(path.read_text())["vectors"]

    for vector in vectors:
        run(testbed.keymaster.new_wallet(vector["mnemonic"], True))
        for account in range(vector["account"] + 1):
            run(testbed.keymaster.create_id(f"Id{account}"))

        nostr = run(testbed.keymaster.add_nostr())

        assert run(testbed.keymaster.export_nsec()) == vector["nsec"]
        assert nostr["pubkey"] == vector["pubkey"]


def test_add_nostr_requires_existing_identity(testbed):
    with pytest.raises(KeymasterError, match="No current ID"):
        run(testbed.keymaster.add_nostr())

    run(testbed.keymaster.create_id("Bob"))
    with pytest.raises(UnknownIDError, match="Unknown ID"):
        run(testbed.keymaster.add_nostr("Unknown"))


def test_import_nostr_stores_nsec_and_signs_with_imported_key(testbed):
    run(testbed.keymaster.create_id("Bob"))
    imported_keypair = generate_jwk_pair()
    imported_nsec = jwk_to_nsec(imported_keypair["privateJwk"])
    imported_nostr = jwk_to_nostr(imported_keypair["publicJwk"])

    nostr = run(testbed.keymaster.import_nostr(imported_nsec))
    signed = run(
        testbed.keymaster.sign_nostr_event(
            {
                "created_at": 1234567890,
                "kind": 1,
                "tags": [["p", "abc123"]],
                "content": "NIP-01 test",
            }
        )
    )

    assert nostr == imported_nostr
    assert run(testbed.keymaster.export_nsec()) == imported_nsec
    assert signed["pubkey"] == imported_nostr["pubkey"]
    assert verify_schnorr(signed["id"], signed["sig"], signed["pubkey"]) is True
    assert signed["id"] == hash_message('[0,"%s",1234567890,1,[["p","abc123"]],"NIP-01 test"]' % imported_nostr["pubkey"])


def test_sign_nostr_event_preserves_fields_and_matches_added_pubkey(testbed):
    run(testbed.keymaster.create_id("Bob"))
    nostr = run(testbed.keymaster.add_nostr())
    event = {
        "created_at": 1700000000,
        "kind": 0,
        "tags": [["e", "abc"], ["p", "def"]],
        "content": '{"name":"Bob"}',
    }

    signed = run(testbed.keymaster.sign_nostr_event(event))

    assert signed["pubkey"] == nostr["pubkey"]
    assert signed["created_at"] == event["created_at"]
    assert signed["kind"] == event["kind"]
    assert signed["tags"] == event["tags"]
    assert signed["content"] == event["content"]


def test_import_nostr_rejects_invalid_nsec(testbed):
    run(testbed.keymaster.create_id("Bob"))

    with pytest.raises(KeymasterError, match="Invalid parameter: nsec"):
        run(testbed.keymaster.import_nostr("not-an-nsec"))


FIXTURE = Path(__file__).resolve().parents[3] / "tests/fixtures/nip44.json"
VECTORS = json.loads(FIXTURE.read_text(encoding="utf-8"))["v2"]


def test_nip44_conversation_keys():
    for v in VECTORS["valid"]["get_conversation_key"]:
        assert nip44.conversation_key(bytes.fromhex(v["sec1"]), v["pub2"]).hex() == v["conversation_key"]
    for v in VECTORS["invalid"]["get_conversation_key"]:
        with pytest.raises(KeymasterError, match="Invalid parameter: peer"):
            nip44.conversation_key(bytes.fromhex(v["sec1"]), v["pub2"])


def test_nip44_invalid_ciphertexts_and_lengths():
    for v in VECTORS["invalid"]["decrypt"]:
        with pytest.raises(KeymasterError, match="Invalid parameter: ciphertext"):
            nip44.decrypt(bytes.fromhex(v["conversation_key"]), v["payload"])
    for length in VECTORS["invalid"]["encrypt_msg_lengths"]:
        with pytest.raises(KeymasterError, match="Invalid parameter: plaintext"):
            nip44.encrypt(bytes(32), "x" * length)


def test_nip44_lone_surrogates():
    for text in ["\ud800", "a\udc00b", "\ud83d"]:
        with pytest.raises(KeymasterError, match="Invalid parameter: plaintext"):
            nip44.encrypt(bytes(32), text)
    assert nip44.decrypt(bytes(32), nip44.encrypt(bytes(32), "a\U0001f600b")) == "a\U0001f600b"


def test_nip44_long_messages():
    for v in VECTORS["valid"]["encrypt_decrypt_long_msg"]:
        text = v["pattern"] * v["repeat"]
        key = bytes.fromhex(v["conversation_key"])
        payload = nip44.encrypt(key, text, bytes.fromhex(v["nonce"]))
        assert hashlib.sha256(payload.encode()).hexdigest() == v["payload_sha256"]
        assert nip44.decrypt(key, payload) == text


def test_nip44_imported_key_vectors(testbed):
    km = testbed.keymaster
    did = run(km.create_id("owner"))
    run(km.create_id("other"))
    for v in VECTORS["valid"]["encrypt_decrypt"]:
        secret = bytes.fromhex(v["sec1"])
        peer = private_key_to_jwk_pair(bytes.fromhex(v["sec2"]))
        remote = jwk_to_nostr(peer["publicJwk"])["pubkey"]
        run(km.import_nostr(jwk_to_nsec(private_key_to_jwk_pair(secret)["privateJwk"]), did))
        key = nip44.conversation_key(secret, remote)
        assert nip44.encrypt(key, v["plaintext"], bytes.fromhex(v["nonce"])) == v["payload"]
        assert run(km.nip44_decrypt(remote, v["payload"], did)) == v["plaintext"]
        with pytest.raises(KeymasterError, match="Invalid parameter: ciphertext"):
            run(km.nip44_decrypt(remote, v["payload"]))


def test_nip44_identity_selection(testbed):
    km = testbed.keymaster
    did = run(km.create_id("alice"))
    alice = run(km.sign_nostr_event({"kind": 1, "tags": [], "content": "", "created_at": 1}))["pubkey"]
    run(km.create_id("bob"))
    bob = run(km.add_nostr())["pubkey"]
    payload = run(km.nip44_encrypt(bob, "fixture", "alice"))
    assert run(km.nip44_decrypt(alice, payload)) == "fixture"
    assert run(km.nip44_decrypt(bob, payload, did)) == "fixture"
    assert run(km.nip44_encrypt(bob, "fixture", did)) != payload
    with pytest.raises(UnknownIDError):
        run(km.nip44_encrypt(bob, "fixture", "missing"))
    with pytest.raises(KeymasterError, match="Invalid parameter: id"):
        run(km.nip44_encrypt(bob, "fixture", ""))
