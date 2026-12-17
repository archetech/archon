from __future__ import annotations

import base64
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path

import pytest

from keymaster import Keymaster, KeymasterError, LightningStateError, UnknownIDError
from keymaster.crypto import hash_message, verify_sig

from .helpers import FakeWalletStore, run, make_testbed


COFFEE_INVOICE = "lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpu9qrsgquk0rl77nj30yxdy8j9vdx85fkpmdla2087ne0xh8nhedh8w27kyke0lp53ut353s06fv3qfegext0eh0ymjpf39tuven09sam30g4vgpfna3rh"
DONATION_INVOICE = "lnbc1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpl2pkx2ctnv5sxxmmwwd5kgetjypeh2ursdae8g6twvus8g6rfwvs8qun0dfjkxaq9qrsgq357wnc5r2ueh7ck6q93dj32dlqnls087fxdwk8qakdyafkq3yap9us6v52vjjsrvywa6rt52cm9r9zqt8r2t7mlcwspyetp5h2tztugp9lfyql"


def test_add_lightning_is_idempotent_and_stores_by_url(testbed):
    run(testbed.keymaster.create_id("Bob"))

    config1 = run(testbed.keymaster.add_lightning())
    config2 = run(testbed.keymaster.add_lightning())

    assert config1 == config2
    assert run(testbed.keymaster.load_wallet())["ids"]["Bob"]["lightning"] == {
        "http://test-drawbridge": config1,
    }


def test_add_lightning_supports_named_ids_and_unknown_ids(testbed):
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.create_id("Bob"))

    alice_config = run(testbed.keymaster.add_lightning("Alice"))

    assert run(testbed.keymaster.load_wallet())["ids"]["Alice"]["lightning"]["http://test-drawbridge"] == alice_config
    assert "lightning" not in run(testbed.keymaster.load_wallet())["ids"]["Bob"]

    with pytest.raises(UnknownIDError, match="Unknown ID"):
        run(testbed.keymaster.add_lightning("Unknown"))


def test_add_and_remove_lightning_support_multiple_urls(testbed):
    run(testbed.keymaster.create_id("Bob"))
    config1 = run(testbed.keymaster.add_lightning())

    testbed.gatekeeper.url = "http://other-drawbridge"
    config2 = run(testbed.keymaster.add_lightning())

    assert config1 != config2
    assert run(testbed.keymaster.load_wallet())["ids"]["Bob"]["lightning"] == {
        "http://test-drawbridge": config1,
        "http://other-drawbridge": config2,
    }

    _empty_wallet(testbed)
    assert run(testbed.keymaster.remove_lightning()) is True
    assert run(testbed.keymaster.load_wallet())["ids"]["Bob"]["lightning"] == {
        "http://test-drawbridge": config1,
    }


def _empty_wallet(testbed):
    async def balance(_invoice_key):
        return {"balance": 0}

    testbed.gatekeeper.get_lightning_balance = balance


def _fails(message):
    async def fail(*_args, **_kwargs):
        raise RuntimeError(message)

    return fail


def _keys(testbed, name="Bob"):
    return run(testbed.keymaster.load_wallet())["ids"][name].get("lightning")


def _services(testbed, did):
    return run(testbed.keymaster.resolve_did(did))["didDocument"].get("service")


def _published(testbed, name="Bob"):
    did = run(testbed.keymaster.create_id(name))
    run(testbed.keymaster.add_lightning())
    run(testbed.keymaster.publish_lightning())
    return did


def test_remove_lightning_refuses_while_the_wallet_holds_funds(testbed):
    did = _published(testbed)
    testbed.gatekeeper.unpublish_lightning = _fails("must not be called")

    with pytest.raises(LightningStateError, match="holds 1000 sats"):
        run(testbed.keymaster.remove_lightning())

    assert _keys(testbed)
    assert len(_services(testbed, did)) == 1


@pytest.mark.parametrize("reply", [None, {}, {"balance": True}])
def test_remove_lightning_treats_an_unreadable_balance_as_a_refusal(testbed, reply):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    async def malformed(_invoice_key):
        return reply

    testbed.gatekeeper.get_lightning_balance = _fails("LNbits is down") if reply is None else malformed

    with pytest.raises(LightningStateError, match="balance could not be read"):
        run(testbed.keymaster.remove_lightning())

    assert _keys(testbed)


def test_remove_lightning_refuses_a_wallet_on_another_node(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)
    testbed.gatekeeper.url = "http://other-drawbridge"

    with pytest.raises(LightningStateError):
        run(testbed.keymaster.remove_lightning())

    assert list(_keys(testbed)) == ["http://test-drawbridge"]


def test_remove_lightning_unpublishes_an_empty_wallet_keeping_other_services(testbed):
    did = _published(testbed)
    doc = run(testbed.keymaster.resolve_did(did))
    other = {"id": f"{did}#other", "type": "Other", "serviceEndpoint": "https://example.com"}
    doc["didDocument"]["service"].append(other)
    run(testbed.keymaster.update_did(did, doc))
    _empty_wallet(testbed)

    unpublished = []
    real = testbed.gatekeeper.unpublish_lightning

    async def unpublish(suffix, proof):
        unpublished.append(suffix)
        return await real(suffix, proof)

    testbed.gatekeeper.unpublish_lightning = unpublish

    assert run(testbed.keymaster.remove_lightning()) is True

    assert unpublished == [did.split(":")[-1]]
    assert _services(testbed, did) == [other]
    assert _keys(testbed) is None


def test_remove_lightning_writes_no_did_update_when_never_published(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)
    before = run(testbed.keymaster.resolve_did(did))["didDocumentMetadata"].get("versionId")

    assert run(testbed.keymaster.remove_lightning()) is True

    assert run(testbed.keymaster.resolve_did(did))["didDocumentMetadata"].get("versionId") == before
    assert _keys(testbed) is None


def test_remove_lightning_keeps_the_keys_when_it_cannot_unpublish(testbed):
    did = _published(testbed)
    _empty_wallet(testbed)

    real_unpublish = testbed.gatekeeper.unpublish_lightning
    testbed.gatekeeper.unpublish_lightning = _fails("directory is down")
    with pytest.raises(LightningStateError, match=r"could not be unpublished \(directory is down\)"):
        run(testbed.keymaster.remove_lightning())
    assert _keys(testbed)

    testbed.gatekeeper.unpublish_lightning = real_unpublish
    real_update = testbed.gatekeeper.update_did
    testbed.gatekeeper.update_did = _fails("gatekeeper is down")
    with pytest.raises(LightningStateError):
        run(testbed.keymaster.remove_lightning())
    assert _keys(testbed)

    async def rejected(_operation):
        return False

    testbed.gatekeeper.update_did = rejected
    for call in (
        testbed.keymaster.remove_lightning,
        testbed.keymaster.unpublish_lightning,
        testbed.keymaster.publish_lightning,
    ):
        with pytest.raises(KeymasterError, match="the DID update was rejected"):
            run(call())
    assert _keys(testbed)

    testbed.gatekeeper.update_did = real_update
    assert run(testbed.keymaster.remove_lightning()) is True
    assert _services(testbed, did) is None
    assert _keys(testbed) is None


def test_a_refused_unpublish_reply_is_a_failure(testbed):
    did = _published(testbed)
    _empty_wallet(testbed)

    async def refused(_suffix, _proof):
        return False

    testbed.gatekeeper.unpublish_lightning = refused

    with pytest.raises(KeymasterError, match="Drawbridge did not unpublish the DID"):
        run(testbed.keymaster.unpublish_lightning())
    with pytest.raises(LightningStateError, match="could not be unpublished"):
        run(testbed.keymaster.remove_lightning())
    assert _keys(testbed)
    assert len(_services(testbed, did)) == 1

    assert run(testbed.keymaster.remove_lightning(None, True)) is True
    assert _keys(testbed) is None


def test_remove_lightning_keeps_a_wallet_added_during_an_overlapping_removal(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)
    real = testbed.gatekeeper.unpublish_lightning
    replacement = {}

    async def create(_name):
        return {"walletId": "w2", "adminKey": "admin2", "invoiceKey": "invoice2"}

    async def overlap(_suffix, _proof):
        testbed.gatekeeper.unpublish_lightning = real
        testbed.gatekeeper.create_lightning_wallet = create
        await testbed.keymaster.remove_lightning()
        replacement.update(await testbed.keymaster.add_lightning())
        return True

    testbed.gatekeeper.unpublish_lightning = overlap

    with pytest.raises(LightningStateError, match="replaced during removal"):
        run(testbed.keymaster.remove_lightning())

    assert _keys(testbed) == {"http://test-drawbridge": replacement}
    assert replacement["adminKey"] == "admin2"


def test_remove_lightning_succeeds_when_an_overlapping_removal_went_first(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)
    real = testbed.gatekeeper.unpublish_lightning

    async def overlap(_suffix, _proof):
        testbed.gatekeeper.unpublish_lightning = real
        await testbed.keymaster.remove_lightning()
        return True

    testbed.gatekeeper.unpublish_lightning = overlap

    assert run(testbed.keymaster.remove_lightning()) is True
    assert _keys(testbed) is None


def test_force_discards_a_funded_wallet_and_unpublishes_it(testbed):
    did = _published(testbed)
    testbed.gatekeeper.get_lightning_balance = _fails("must not be called")

    assert run(testbed.keymaster.remove_lightning(None, True)) is True

    assert _services(testbed, did) is None
    assert _keys(testbed) is None


def test_force_discards_the_keys_even_if_the_did_update_is_rejected(testbed):
    _published(testbed)

    async def rejected(_operation):
        return False

    testbed.gatekeeper.update_did = rejected

    assert run(testbed.keymaster.remove_lightning(None, True)) is True
    assert _keys(testbed) is None


def test_force_works_with_the_node_unreachable_and_unpublishing_can_follow(testbed):
    did = _published(testbed)
    real_unpublish = testbed.gatekeeper.unpublish_lightning
    testbed.gatekeeper.get_lightning_balance = _fails("node is down")
    testbed.gatekeeper.unpublish_lightning = _fails("node is down")

    assert run(testbed.keymaster.remove_lightning(None, True)) is True
    assert _keys(testbed) is None
    assert len(_services(testbed, did)) == 1

    testbed.gatekeeper.unpublish_lightning = real_unpublish
    assert run(testbed.keymaster.unpublish_lightning()) is True
    assert _services(testbed, did) is None


def test_force_discards_every_node_the_flat_format_and_without_a_drawbridge(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    testbed.gatekeeper.url = "http://other-drawbridge"
    run(testbed.keymaster.add_lightning())

    run(testbed.keymaster.remove_lightning(None, True))
    assert _keys(testbed) is None

    wallet = run(testbed.keymaster.load_wallet())
    wallet["ids"]["Bob"]["lightning"] = {"walletId": "w1", "adminKey": "admin1", "invoiceKey": "invoice1"}
    run(testbed.keymaster.save_wallet(wallet, True))
    testbed.gatekeeper.create_lightning_wallet = None

    run(testbed.keymaster.remove_lightning(None, True))
    assert _keys(testbed) is None


@pytest.mark.parametrize("force", ["true", 1, {}])
def test_remove_lightning_does_not_take_a_truthy_value_for_force(testbed, force):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    with pytest.raises(LightningStateError):
        run(testbed.keymaster.remove_lightning(None, force))

    assert _keys(testbed)


def test_remove_lightning_acts_on_the_named_identity(testbed):
    run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.add_lightning())
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)

    run(testbed.keymaster.remove_lightning("Alice"))

    assert _keys(testbed, "Alice") is None
    assert _keys(testbed, "Bob")


def test_remove_lightning_succeeds_with_nothing_configured(testbed):
    run(testbed.keymaster.create_id("Bob"))

    assert run(testbed.keymaster.remove_lightning()) is True


def test_remove_id_refuses_lightning_keys_on_any_node_until_they_are_removed(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    testbed.gatekeeper.url = "http://other-drawbridge"

    with pytest.raises(LightningStateError):
        run(testbed.keymaster.remove_id("Bob"))
    assert "Bob" in run(testbed.keymaster.load_wallet())["ids"]

    run(testbed.keymaster.remove_lightning("Bob", True))

    assert run(testbed.keymaster.remove_id("Bob")) is True


def test_fix_wallet_keeps_a_revoked_identity_holding_keys(testbed):
    bob = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    dave = run(testbed.keymaster.create_id("Dave"))
    run(testbed.keymaster.revoke_did(bob))
    run(testbed.keymaster.revoke_did(dave))

    result = run(testbed.keymaster.fix_wallet())

    assert result["idsRemoved"] == 1
    assert result["idsKept"] == ["Bob"]
    ids = run(testbed.keymaster.load_wallet())["ids"]
    assert ids["Bob"]["lightning"]
    assert "Dave" not in ids


def test_remove_id_allows_an_empty_lightning_entry(testbed):
    run(testbed.keymaster.create_id("Bob"))
    wallet = run(testbed.keymaster.load_wallet())
    wallet["ids"]["Bob"]["lightning"] = {}
    run(testbed.keymaster.save_wallet(wallet, True))

    assert run(testbed.keymaster.remove_id("Bob")) is True


def test_get_lightning_config_migrates_old_flat_format(testbed):
    run(testbed.keymaster.create_id("Bob"))
    wallet = run(testbed.keymaster.load_wallet())
    wallet["ids"]["Bob"]["lightning"] = {
        "walletId": "w1",
        "adminKey": "admin1",
        "invoiceKey": "invoice1",
    }
    assert run(testbed.keymaster.save_wallet(wallet, True)) is True

    assert run(testbed.keymaster.get_lightning_balance())["balance"] == 1000
    assert run(testbed.keymaster.load_wallet())["ids"]["Bob"]["lightning"] == {
        "http://test-drawbridge": {
            "walletId": "w1",
            "adminKey": "admin1",
            "invoiceKey": "invoice1",
        }
    }


def test_lightning_gateway_methods_and_publish_cycle(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    assert run(testbed.keymaster.get_lightning_balance())["balance"] == 1000
    assert run(testbed.keymaster.create_lightning_invoice(100, "coffee"))["paymentRequest"] == "lnbc100"
    assert run(testbed.keymaster.pay_lightning_invoice("lnbc100..."))["paymentHash"].startswith("paid-")
    assert run(testbed.keymaster.check_lightning_payment("hash123"))["paymentHash"] == "hash123"
    assert run(testbed.keymaster.get_lightning_payments())[0]["amount"] == 100

    assert run(testbed.keymaster.publish_lightning()) is True
    services = run(testbed.keymaster.resolve_did(did))["didDocument"]["service"]
    assert services == [
        {
            "id": f"{did}#lightning",
            "type": "Lightning",
            "serviceEndpoint": f"http://test-drawbridge/invoice/{did.split(':')[-1]}",
        }
    ]

    assert run(testbed.keymaster.unpublish_lightning()) is True
    assert "service" not in run(testbed.keymaster.resolve_did(did))["didDocument"]


def test_lightning_config_is_scoped_to_current_url(testbed):
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    testbed.gatekeeper.url = "http://other-drawbridge"

    with pytest.raises(KeymasterError, match="^Lightning not configured: No Lightning wallet configured"):
        run(testbed.keymaster.get_lightning_balance())


def test_publish_lightning_uses_public_host_and_replaces_existing_service(testbed):
    async def publish_with_public_host(did: str, invoice_key: str, _proof: dict):
        return {"ok": True, "publicHost": "http://abc123.onion:4222", "did": did, "invoiceKey": invoice_key}

    testbed.gatekeeper.publish_lightning = publish_with_public_host
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    assert run(testbed.keymaster.publish_lightning()) is True
    assert run(testbed.keymaster.publish_lightning()) is True

    services = run(testbed.keymaster.resolve_did(did))["didDocument"]["service"]
    assert len(services) == 1
    assert services[0]["serviceEndpoint"] == f"http://abc123.onion:4222/invoice/{did.split(':')[-1]}"


def test_decode_lightning_invoice_vectors(testbed):
    coffee = run(testbed.keymaster.decode_lightning_invoice(COFFEE_INVOICE))
    donation = run(testbed.keymaster.decode_lightning_invoice(DONATION_INVOICE))

    assert coffee["amount"] == "250000 sats"
    assert coffee["description"] == "1 cup coffee"
    assert coffee["payment_hash"] == "0001020304050607080900010203040506070809000102030405060708090102"
    assert coffee["expiry"] == "60 seconds"
    assert coffee["network"] == "bc"
    assert coffee["expires"] == "2017-06-01T10:58:38Z"

    assert "amount" not in donation
    assert donation["description"] == "Please consider supporting this project"
    assert donation["payment_hash"] == "0001020304050607080900010203040506070809000102030405060708090102"
    assert donation["network"] == "bc"
    assert "expiry" not in donation
    assert "expires" not in donation

    with pytest.raises(KeymasterError, match="Invalid parameter: bolt11"):
        run(testbed.keymaster.decode_lightning_invoice(""))

    with pytest.raises(Exception):
        run(testbed.keymaster.decode_lightning_invoice("not-a-valid-invoice"))


def test_zap_lightning_resolves_alias_and_lud16(testbed):
    alice = run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    alias_payment = run(testbed.keymaster.zap_lightning("Alice", 21, "thanks"))
    lud16_payment = run(testbed.keymaster.zap_lightning("alice@example.com", 5))

    assert alias_payment["did"] == alice
    assert alias_payment["amount"] == 21
    assert alias_payment["memo"] == "thanks"
    assert alias_payment["paymentHash"].startswith("zap-")
    assert lud16_payment["did"] == "alice@example.com"


def test_lightning_validation_and_unavailable_gateway(testbed):
    run(testbed.keymaster.create_id("Bob"))

    with pytest.raises(KeymasterError, match="Invalid parameter: amount"):
        run(testbed.keymaster.create_lightning_invoice(0, "test"))

    with pytest.raises(KeymasterError, match="Invalid parameter: bolt11"):
        run(testbed.keymaster.pay_lightning_invoice(""))

    with pytest.raises(KeymasterError, match="Invalid parameter: did"):
        run(testbed.keymaster.zap_lightning("", 100))

    with pytest.raises(KeymasterError, match="Invalid parameter: amount"):
        run(testbed.keymaster.zap_lightning("NotAKnownAlias", 0))

    with pytest.raises(KeymasterError, match="^Lightning not configured: No Lightning wallet configured"):
        run(testbed.keymaster.get_lightning_payments())

    class PlainGatekeeper:
        def __init__(self, delegate):
            self._delegate = delegate
            self.url = delegate.url

        async def list_registries(self):
            return await self._delegate.list_registries()

        async def create_did(self, operation):
            return await self._delegate.create_did(operation)

        async def resolve_did(self, did, options=None):
            return await self._delegate.resolve_did(did, options)

        async def update_did(self, operation):
            return await self._delegate.update_did(operation)

        async def delete_did(self, operation):
            return await self._delegate.delete_did(operation)

        async def get_block(self, registry, block=None):
            return await self._delegate.get_block(registry, block)

        async def search(self, query):
            return await self._delegate.search(query)

        async def add_data(self, data):
            return await self._delegate.add_data(data)

        async def get_data(self, cid):
            return await self._delegate.get_data(cid)

        async def add_text(self, text):
            return await self._delegate.add_text(text)

        async def get_text(self, cid):
            return await self._delegate.get_text(cid)

    plain_gatekeeper = PlainGatekeeper(make_testbed().gatekeeper)
    plain_keymaster = Keymaster(gatekeeper=plain_gatekeeper, wallet_store=FakeWalletStore(), passphrase="passphrase")
    run(plain_keymaster.load_or_create_wallet())
    run(plain_keymaster.create_id("Bob"))

    with pytest.raises(KeymasterError, match="Gateway does not support Lightning"):
        run(plain_keymaster.add_lightning())


VECTORS = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "lightning-publication-vectors.json").read_text()
)


def _publication(action, did, invoice_key=None):
    """The document the Lightning mediator rebuilds and checks the proof against."""
    if action == "publish":
        return {"service": "Lightning", "action": action, "did": did, "invoiceKey": invoice_key}
    return {"service": "Lightning", "action": action, "did": did}


def _digest(keymaster, document, proof):
    config = {key: value for key, value in proof.items() if key != "proofValue"}
    return hash_message(keymaster._data_integrity_payload(document, config))


def _signature(proof):
    return base64.urlsafe_b64decode(proof["proofValue"] + "==").hex()


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda case: case["name"])
def test_lightning_publication_vectors_hash_and_verify_as_in_typescript(testbed, case):
    document = _publication(case["action"], VECTORS["did"], case.get("invoiceKey"))

    assert document == case["document"]
    assert _digest(testbed.keymaster, document, case["proof"]) == case["digest"]
    assert verify_sig(case["digest"], _signature(case["proof"]), VECTORS["keypair"]["publicJwk"])


def _proved_by(testbed, proof, action, did, invoice_key=None):
    doc = run(testbed.keymaster.resolve_did(did, {"confirm": "true"}))
    jwk = doc["didDocument"]["verificationMethod"][0]["publicKeyJwk"]
    created = datetime.fromisoformat(proof["created"].replace("Z", "+00:00"))

    assert proof["type"] == "DataIntegrityProof"
    assert proof["cryptosuite"] == "archon-ecdsa-secp256k1-jcs-2026"
    assert proof["proofPurpose"] == "authentication"
    assert proof["verificationMethod"] == f"{did}#key-1"
    assert "=" not in proof["proofValue"]
    assert abs((datetime.now(timezone.utc) - created).total_seconds()) < 300
    digest = _digest(testbed.keymaster, _publication(action, did, invoice_key), proof)
    return verify_sig(digest, _signature(proof), jwk)


def test_publish_and_unpublish_send_a_proof_of_control_of_the_did(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    invoice_key = _keys(testbed)["http://test-drawbridge"]["invoiceKey"]

    run(testbed.keymaster.publish_lightning())
    run(testbed.keymaster.unpublish_lightning())

    published, unpublished = testbed.gatekeeper.lightning_proofs
    assert _proved_by(testbed, published, "publish", did, invoice_key)
    assert _proved_by(testbed, unpublished, "unpublish", did)
    assert not _proved_by(testbed, published, "unpublish", did)
    assert not _proved_by(testbed, published, "publish", did, "another-key")


def test_publish_lightning_signs_as_the_named_identity(testbed):
    alice = run(testbed.keymaster.create_id("Alice"))
    run(testbed.keymaster.add_lightning("Alice"))
    run(testbed.keymaster.create_id("Bob"))
    invoice_key = _keys(testbed, "Alice")["http://test-drawbridge"]["invoiceKey"]

    run(testbed.keymaster.publish_lightning("Alice"))

    assert _proved_by(testbed, testbed.gatekeeper.lightning_proofs[0], "publish", alice, invoice_key)


def test_remove_lightning_names_a_revoked_identity_as_deactivated(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    _empty_wallet(testbed)
    run(testbed.keymaster.revoke_did(did))

    assert run(testbed.keymaster.remove_lightning()) is True

    assert "lightning" not in run(testbed.keymaster.load_wallet())["ids"]["Bob"]
    assert testbed.gatekeeper.lightning_unpublications == [{"deactivated": did}]
    assert testbed.gatekeeper.lightning_proofs == []


def test_unpublish_lightning_signs_while_a_revocation_waits_to_be_confirmed(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())
    confirmed = run(testbed.gatekeeper.resolve_did(did))
    run(testbed.keymaster.revoke_did(did))
    resolve_latest = testbed.gatekeeper.resolve_did

    async def resolve_did(target, options=None):
        if target == did and (options or {}).get("confirm"):
            return deepcopy(confirmed)
        return await resolve_latest(target, options)

    testbed.gatekeeper.resolve_did = resolve_did
    assert run(testbed.keymaster.resolve_did(did))["didDocumentMetadata"].get("deactivated")

    run(testbed.keymaster.unpublish_lightning())

    [authority] = testbed.gatekeeper.lightning_unpublications
    assert list(authority) == ["proof"]
    assert _proved_by(testbed, authority["proof"], "unpublish", did)


def test_unpublish_lightning_sends_a_proof_for_a_live_identity(testbed):
    did = run(testbed.keymaster.create_id("Bob"))
    run(testbed.keymaster.add_lightning())

    run(testbed.keymaster.unpublish_lightning())

    [authority] = testbed.gatekeeper.lightning_unpublications
    assert list(authority) == ["proof"]
    assert _proved_by(testbed, authority["proof"], "unpublish", did)
