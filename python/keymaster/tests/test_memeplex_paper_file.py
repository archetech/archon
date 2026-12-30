"""What a paper's PDF or source file is, in the Python port.

tests/memeplex/paper-file.test.ts runs the same vectors through
``paperFileType`` in @didcid/memeplex.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest

from keymaster.memeplex_documents import paper_file_type

ROOT = Path(__file__).resolve().parents[3]
VECTORS = json.loads((ROOT / "tests" / "fixtures" / "memeplex-paper-file-vectors.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", [pytest.param(case, id=case["name"]) for case in VECTORS["cases"]])
def test_paper_file_type(case):
    assert paper_file_type(case["kind"], base64.b64decode(case["base64"])) == case["type"]


def test_an_empty_file():
    assert paper_file_type("pdf", b"") is None
    assert paper_file_type("source", b"") == "application/x-tex"
