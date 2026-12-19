"""Validity of Memeplex objects, grants and grant requests in the Python port.

tests/memeplex/schemas.test.ts runs the same signed vectors through the
TypeScript validators, which are compiled from the same schema files.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import pytest

from keymaster import memeplex_validate as validate

ROOT = Path(__file__).resolve().parents[3]
PUBLISHED = ROOT / "share" / "schema" / "memeplex" / "v1"
VECTORS = json.loads((ROOT / "tests" / "fixtures" / "memeplex-v1-vectors.json").read_text(encoding="utf-8"))["cases"]

DID = "did:cid:bagaaieraauthorauthorauthorauthorauthorauthorauthorauthor"
VERSION = "bagaaieraversionversionversionversionversionversionversionv"


def judge(case):
    data = case["request"] if "request" in case else case["operation"]["data"][case["member"]]
    if case["member"] == "memeplex":
        return validate.validate_object(data)
    if case["member"] == "memeplexGrant":
        return validate.validate_grant(data)
    return validate.validate_grant_request(data)


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS])
def test_each_signed_vector_has_the_outcome_it_states(case):
    assert judge(case) == case["expect"]


def test_the_vectors_show_every_outcome():
    assert sorted({case["expect"] for case in VECTORS}) == [
        "expiry-instant", "first-published", "kind", "paper-authors", "passage-bounds", "rating-bounds", "schema", "unsupported", "valid", "version",
    ]


def test_the_package_carries_the_published_schemas_as_they_are():
    carried = sorted(path.name for path in validate.SCHEMA_DIR.glob("*.json"))
    published = sorted(path.name for path in PUBLISHED.glob("*.json"))

    assert carried == published == sorted(f"{name}.json" for name in validate.SCHEMA_NAMES)
    stale = [name for name in published if (validate.SCHEMA_DIR / name).read_bytes() != (PUBLISHED / name).read_bytes()]
    assert stale == [], (
        "the copy in python/keymaster/src/keymaster/schemas/memeplex/v1 is out of date: "
        "cp share/schema/memeplex/v1/*.json python/keymaster/src/keymaster/schemas/memeplex/v1/"
    )


def test_the_kinds_registries_and_actions_are_those_of_the_schemas():
    assert set(validate.KINDS) == {name for name in validate.SCHEMA_NAMES if not name.startswith("grant")}
    assert list(validate.PERMITTED_REGISTRIES) == validate.schema("grant-request")["properties"]["registries"]["items"]["enum"]
    assert sorted(set(validate.ACTIONS.values())) == sorted(validate.schema("grant")["$defs"]["action"]["anyOf"][0]["enum"])
    assert validate.action_for("paper") == "memeplex:post"
    assert validate.action_for("toString") is None
    assert validate.action_for(None) is None


def post(**fields):
    return {"v": 1, "kind": "post", "author": DID, **fields}


@pytest.mark.parametrize("value, expected", [
    # $ matches only at the end, as in JavaScript; Python's would also match
    # before a final newline.
    (post(text="Hi", author=DID + "\n"), "schema"),
    (post(firstPublished="2026-01-01\n", text="Hi"), "schema"),
    (post(original="https://example.com/\n", text="Hi"), "schema"),
    # \s is JavaScript's: U+FEFF is white space there and U+001C is not.
    (post(original="https://example.com/﻿x", text="Hi"), "schema"),
    (post(original="https://example.com/\x1cx", text="Hi"), "valid"),
    # A boolean is not a number, and 1.0 is the integer 1.
    ({**post(text="Hi"), "v": True}, "version"),
    ({**post(text="Hi"), "v": 1.0}, "valid"),
    ({**post(text="Hi"), "v": 2}, "unsupported"),
    # JavaScript reads an integer too large for a double as Infinity, which
    # is not an integer; one that fits is.
    ({**post(text="Hi"), "v": 10**400}, "version"),
    ({**post(text="Hi"), "v": 2**64}, "unsupported"),
    ({"v": 1, "kind": "rating", "author": DID, "target": DID, "targetVersion": VERSION, "rating": 1, "min": 0, "max": 10**400}, "schema"),
    ({"v": 1, "kind": "rating", "author": DID, "target": DID, "targetVersion": VERSION, "rating": True, "min": 0, "max": 5}, "schema"),
    ({"v": 1, "kind": "rating", "author": DID, "target": DID, "targetVersion": VERSION, "rating": 3.0, "min": 0, "max": 5}, "valid"),
    ({"v": 1, "kind": "rating", "author": DID, "target": DID, "targetVersion": VERSION, "rating": 6, "min": 0, "max": 5}, "rating-bounds"),
    # Lengths are counted in code points.
    (post(title="😀" * 300, text="Hi"), "valid"),
    (post(title="😀" * 301, text="Hi"), "schema"),
    (post(tags=["a", "a"], text="Hi"), "valid"),
    ({"v": 1, "kind": "paper", "author": DID, "title": "T", "summary": "S", "authors": [DID, DID],
      "content": {"cid": VERSION, "type": "text/markdown", "bytes": 1}}, "schema"),
    (post(text="Hi", firstPublished="2026-02-29"), "first-published"),
    (["not", "an", "object"], "schema"),
    ({**post(text="Hi"), "kind": "toString"}, "kind"),
])
def test_objects_are_judged_as_the_typescript_validators_judge_them(value, expected):
    assert validate.validate_object(value) == expected


def test_a_grant_or_request_with_an_instant_that_does_not_exist_is_refused():
    grant = {"v": 1, "client": DID, "expiresAt": "2027-02-29T00:00:00Z"}

    assert validate.validate_grant(grant) == "expiry-instant"
    assert validate.validate_grant({**grant, "expiresAt": "2028-02-29T23:59:59.5Z"}) == "valid"
    assert validate.validate_grant({**grant, "expiresAt": "2028-02-29T23:59:59Z\n"}) == "schema"
    assert validate.validate_grant_request({"v": 1, "name": "A", "registries": ["BTC:mainnet", "BTC:mainnet"]}) == "schema"
    assert validate.validate_grant_request({"v": 1, "name": "A", "registries": ["BTC:mainnet"]}) == "valid"


def test_a_schema_keyword_the_reader_does_not_know_is_refused_rather_than_ignored():
    with pytest.raises(ValueError, match="unsupported schema keyword: format"):
        validate._valid({"type": "string", "format": "uri"}, "x", {})


@pytest.mark.parametrize("items, unique", [
    ([1, 1.0], False),
    ([1, True], True),
    ([0, False], True),
    ([None, False], True),
    (["1", 1], True),
    ([[1, "a"], [1.0, "a"]], False),
    ([[1, "a"], ["a", 1]], True),
    ([{"a": 1, "b": [2]}, {"b": [2.0], "a": 1}], False),
    ([{"a": 1}, {"a": True}], True),
    ([{"a": 1}, {"a": 1, "b": 1}], True),
    ([10**400, 10**400], False),
    ([float("nan"), float("nan")], True),
])
def test_unique_items_compares_items_as_json_values(items, unique):
    assert validate._valid({"uniqueItems": True}, items, {}) is unique
    assert unique is all(
        not validate._same(items[i], items[j]) for i in range(len(items)) for j in range(i + 1, len(items))
    )


DIGITS = str.maketrans("0123456789", "abcdefghij")


def test_a_grant_with_a_long_list_of_actions_is_judged_quickly():
    # Each a pinned DID URL, with the index written in letters a to j.
    distinct = [f"{DID}?versionId=b{'a' * 20}" + str(index).translate(DIGITS) for index in range(20_000)]
    started = time.perf_counter()

    assert validate.validate_grant({"v": 1, "client": DID, "actions": distinct}) == "valid"
    assert validate.validate_grant({"v": 1, "client": DID, "actions": [*distinct, distinct[0]]}) == "schema"
    assert validate.validate_grant({"v": 1, "client": DID, "actions": [f"x{index}" for index in range(20_000)]}) == "schema"
    assert time.perf_counter() - started < 5
