"""A client's site: the https address a client states on its own DID document
as the service entry ``<did>#site`` of type ``Site``.

tests/keymaster/site.test.ts is this file for the TypeScript port, and both run
tests/fixtures/site-vectors.json.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from keymaster import KeymasterError
from keymaster import grant as grants

from .helpers import run

FIXTURES = Path(__file__).resolve().parents[3] / "tests" / "fixtures"
SITE_CASES = json.loads((FIXTURES / "site-vectors.json").read_text(encoding="utf-8"))["cases"]
REFUSED = "Invalid parameter: url: an https address with a host name and no user name or password is needed"


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in SITE_CASES])
def test_a_document_is_read_as_its_vector_states(case):
    assert grants.site_of(case["doc"]) == case["expect"]


def test_there_are_vectors_that_state_a_site_and_vectors_that_state_none():
    assert any(case["expect"] is not None for case in SITE_CASES)
    assert any(case["expect"] is None for case in SITE_CASES)


def test_an_address_is_accepted_as_it_is_read():
    assert grants.site_address("https://example.org/memepool") == "https://example.org/memepool"
    assert grants.site_address("http://example.org/memepool") is None
    assert grants.site_address(None) is None


@pytest.fixture
def client(testbed):
    testbed.did = run(testbed.keymaster.create_id("Client", {"registry": "hyperswarm"}))
    return testbed


def other(did):
    return {"id": f"{did}#email", "type": "Email", "serviceEndpoint": "mailto:client@example.org"}


def current(bed):
    doc = run(bed.keymaster.resolve_did(bed.did))
    return doc, int(doc["didDocumentMetadata"]["versionSequence"])


def with_services(bed, services):
    doc, _ = current(bed)
    run(bed.keymaster.update_did(bed.did, {
        "didDocument": {**doc["didDocument"], "service": services},
        "didDocumentData": {"name": "Client"},
    }))


def site_entry(did, url):
    return {"id": f"{did}#site", "type": "Site", "serviceEndpoint": url}


# publish_site ----------------------------------------------------------------


def test_publish_site_states_the_site_as_the_entry_did_site_of_type_site(client):
    assert run(client.keymaster.publish_site("https://example.org/memepool")) is True

    doc, _ = current(client)
    assert doc["didDocument"]["service"] == [site_entry(client.did, "https://example.org/memepool")]
    assert grants.site_of(doc) == "https://example.org/memepool"


def test_publish_site_keeps_every_other_service_entry_and_every_other_part_of_the_document(client):
    with_services(client, [other(client.did)])
    before, _ = current(client)

    run(client.keymaster.publish_site("https://example.org/memepool"))
    doc, _ = current(client)

    assert doc["didDocument"]["service"] == [other(client.did), site_entry(client.did, "https://example.org/memepool")]
    assert doc["didDocumentData"] == {"name": "Client"}
    assert doc["didDocument"]["verificationMethod"] == before["didDocument"]["verificationMethod"]
    assert doc["didDocument"]["authentication"] == before["didDocument"]["authentication"]


def test_publish_site_replaces_a_site_entry_where_it_is_and_one_with_a_relative_id_too(client):
    with_services(client, [{"id": "#site", "type": "Site", "serviceEndpoint": "https://old.example.org"}, other(client.did)])

    run(client.keymaster.publish_site("https://example.org/memepool"))

    doc, _ = current(client)
    assert doc["didDocument"]["service"] == [site_entry(client.did, "https://example.org/memepool"), other(client.did)]


def test_publish_site_writes_nothing_when_the_document_already_states_the_address(client):
    run(client.keymaster.publish_site("https://example.org/memepool"))
    _, version = current(client)

    assert run(client.keymaster.publish_site("https://example.org/memepool")) is True
    assert current(client)[1] == version

    assert run(client.keymaster.publish_site("https://example.org/other")) is True
    assert current(client)[1] == version + 1


@pytest.mark.parametrize("url", [
    "http://example.org/memepool",
    "https://user@example.org/memepool",
    "https://localhost/memepool",
    "https://203.0.113.5",
    "example.org",
    "",
    7,
])
def test_publish_site_refuses_an_address_a_site_may_not_have_and_writes_nothing(client, url):
    _, version = current(client)

    with pytest.raises(KeymasterError, match=f"^{REFUSED}$"):
        run(client.keymaster.publish_site(url))
    assert current(client)[1] == version


# unpublish_site --------------------------------------------------------------


def test_unpublish_site_removes_the_site_entry_and_keeps_every_other(client):
    with_services(client, [other(client.did)])
    run(client.keymaster.publish_site("https://example.org/memepool"))

    assert run(client.keymaster.unpublish_site()) is True

    doc, _ = current(client)
    assert doc["didDocument"]["service"] == [other(client.did)]
    assert doc["didDocumentData"] == {"name": "Client"}


def test_unpublish_site_removes_the_list_of_services_when_the_site_was_the_only_entry(client):
    run(client.keymaster.publish_site("https://example.org/memepool"))
    run(client.keymaster.unpublish_site())

    assert "service" not in current(client)[0]["didDocument"]


def test_unpublish_site_removes_an_entry_with_a_relative_id(client):
    with_services(client, [{"id": "#site", "type": "Site", "serviceEndpoint": "https://example.org"}])
    run(client.keymaster.unpublish_site())

    assert "service" not in current(client)[0]["didDocument"]


def test_unpublish_site_writes_nothing_when_there_is_no_site_entry(client):
    with_services(client, [other(client.did)])
    _, version = current(client)

    assert run(client.keymaster.unpublish_site()) is True
    assert current(client)[1] == version
