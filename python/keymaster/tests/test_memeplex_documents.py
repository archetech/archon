"""The documents a feed's or a collection's ``content`` refers to, in the
Python port.

tests/memeplex/documents.test.ts runs the same vectors through the TypeScript
readers in @didcid/memeplex.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from keymaster.memeplex_documents import COLLECTION_LIMIT, read_collection_or_why, read_feed_or_why

ROOT = Path(__file__).resolve().parents[3]
VECTORS = json.loads((ROOT / "tests" / "fixtures" / "memeplex-document-vectors.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS["collection"]])
def test_collection_document(case):
    assert read_collection_or_why(case["text"]).get("problem") == case["problem"]


def test_collection_document_is_at_most_the_limit_in_bytes():
    def text(padding):
        return json.dumps({"collection": 1, "entries": [], "text": "x" * padding}, separators=(",", ":"))

    fits = COLLECTION_LIMIT - len(text(0))
    assert read_collection_or_why(text(fits)).get("problem") is None
    assert read_collection_or_why(text(fits + 1))["problem"] == f"a collection's document is at most {COLLECTION_LIMIT} bytes"


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS["feed"]])
def test_feed_document(case):
    assert read_feed_or_why(case["text"]).get("problem") == case["problem"]


def test_feed_document_keeps_only_its_title_and_lists():
    did = "did:cid:bagaaierafollowedaaaaaaaaaaaaaaaaaaaaaaaaaa"
    text = json.dumps({"feed": 1, "title": "T", "follows": [did], "hides": [], "labellers": [],
                       "hideLabels": ["spam"], "includes": [did], "later": 1})
    assert read_feed_or_why(text) == {"feed": 1, "title": "T", "follows": [did], "hides": [], "labellers": [], "hideLabels": ["spam"]}
