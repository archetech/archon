"""The passage of its target that a response names (``passage``), and whether
it holds: docs/plans/memeplex-reference-1436.md, "Passages".

This is packages/memeplex/src/passage.ts for the Python port, and gives the
same answer for every input. Both run tests/fixtures/passage-vectors.json.

A passage is checked against the source text of the target version: the bytes
of its body (``content``) where it has one, and the UTF-8 encoding of its
``text`` otherwise. Offsets count bytes, which every language counts the same
way. A passage that does not hold is ignored, and the response is one on the
whole version.
"""

from __future__ import annotations

import re
from typing import Any

_SURROGATE = re.compile("[\ud800-\udfff]")


def _bytes_of(source: bytes | str) -> bytes:
    # A lone surrogate, which JSON can carry and UTF-8 cannot, is encoded as
    # U+FFFD, as JavaScript's TextEncoder encodes it.
    if isinstance(source, str):
        return _SURROGATE.sub("�", source).encode("utf-8")
    return bytes(source)


def _offset(value: Any) -> int | None:
    # JSON has one number type: 1.0 is the integer 1, as it is in JavaScript.
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def passage_in(source: bytes | str, passage: Any) -> dict[str, int] | None:
    """The range of ``passage`` in ``source`` where it holds: ``0 <= start <
    end <=`` the source's length in bytes, and the bytes from ``start`` to
    ``end`` are valid UTF-8 that decodes to exactly ``exact``. Otherwise None."""
    if not isinstance(passage, dict):
        return None
    start, end, exact = _offset(passage.get("start")), _offset(passage.get("end")), passage.get("exact")
    data = _bytes_of(source)

    if start is None or end is None or not isinstance(exact, str) or start < 0 or start >= end or end > len(data):
        return None
    try:
        # A range that splits a character at either end is not valid UTF-8.
        # "utf-8", not "utf-8-sig", keeps a leading U+FEFF as a character.
        text = data[start:end].decode("utf-8")
    except UnicodeDecodeError:
        return None
    return {"start": start, "end": end} if text == exact else None


def passage_again(source: bytes | str, exact: Any) -> dict[str, int] | None:
    """The range of ``exact`` in another version's source, where its UTF-8
    bytes occur there exactly once, counting occurrences that overlap.
    Otherwise None. A range found here is one where ``passage_in`` holds."""
    if not isinstance(exact, str) or exact == "":
        return None
    try:
        needle = exact.encode("utf-8")
    except UnicodeEncodeError:
        # A quote with a lone surrogate has no UTF-8 encoding.
        return None
    haystack = _bytes_of(source)

    found = haystack.find(needle)
    if found < 0 or haystack.find(needle, found + 1) >= 0:
        return None
    return {"start": found, "end": found + len(needle)}
