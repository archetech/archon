"""Where a response's passage holds in its target's source text, and where its
quote is found again in another version's, in the Python port.

tests/memeplex/passage.test.ts runs the same vectors through the TypeScript
functions.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from keymaster.memeplex_passage import passage_again, passage_in

ROOT = Path(__file__).resolve().parents[3]
VECTORS = json.loads((ROOT / "tests" / "fixtures" / "passage-vectors.json").read_text(encoding="utf-8"))


def source_of(case):
    return case["text"] if "text" in case else bytes.fromhex(case["bytes"])


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS["in"]])
def test_passage_in(case):
    assert passage_in(source_of(case), case["passage"]) == case["expect"]


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS["again"]])
def test_passage_again(case):
    assert passage_again(source_of(case), case["exact"]) == case["expect"]


def test_a_range_passage_again_finds_is_one_where_the_passage_holds():
    for case in (each for each in VECTORS["again"] if each["expect"]):
        assert passage_in(source_of(case), {**case["expect"], "exact": case["exact"]}) == case["expect"]


def test_a_body_is_read_as_bytes_and_a_text_as_its_utf8_encoding():
    text = "naïve 😀"
    passage = {"start": 7, "end": 11, "exact": "😀"}

    assert passage_in(text, passage) == {"start": 7, "end": 11}
    assert passage_in(text.encode("utf-8"), passage) == {"start": 7, "end": 11}
