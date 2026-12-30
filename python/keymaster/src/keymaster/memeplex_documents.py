"""The JSON documents a Memeplex feed's or collection's ``content`` refers to,
read by the rules of ``packages/memeplex/src/feed.ts`` and
``packages/memeplex/src/collection.ts``.

Both ports run ``tests/fixtures/memeplex-document-vectors.json``. The rules
are written to read a document as JavaScript's ``JSON.parse`` does: NaN and
Infinity are not JSON, and ``true`` is not the number 1.
"""

from __future__ import annotations

import json
import re
from typing import Any

# The most bytes of a collection's document an indexer reads.
COLLECTION_LIMIT = 1_000_000
# The deepest an entry may be: an entry of the document is at depth 1.
COLLECTION_DEPTH = 4
# The most entries a collection's document may have, at every depth together.
COLLECTION_ENTRIES = 2000
# The longest title, in code points, as the longest title of an object.
TITLE_LENGTH = 300

_DID = re.compile(r"did:[a-z0-9]+:[A-Za-z0-9._:%-]+")
_VERSION_ID = re.compile(r"b[a-z2-7]{20,}")


class _NotJson(ValueError):
    pass


def _reject_constant(name: str) -> Any:
    raise _NotJson(name)


def _parse(text: str) -> Any:
    try:
        return json.loads(text, parse_constant=_reject_constant)
    except ValueError:
        raise _NotJson() from None


def _is_one(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value == 1


def _is_did(value: Any) -> bool:
    return isinstance(value, str) and _DID.fullmatch(value) is not None


class _Broken(Exception):
    pass


def _read_entries(entries: Any, depth: int, count: list[int]) -> list[dict[str, Any]]:
    if not isinstance(entries, list):
        raise _Broken("`entries` is a list")
    if depth > COLLECTION_DEPTH:
        raise _Broken(f"entries are at most {COLLECTION_DEPTH} deep")

    read: list[dict[str, Any]] = []
    for value in entries:
        count[0] += 1
        if not isinstance(value, dict):
            raise _Broken("each entry is an object")
        if count[0] > COLLECTION_ENTRIES:
            raise _Broken(f"a collection has at most {COLLECTION_ENTRIES} entries")

        entry: dict[str, Any] = {}
        did = value.get("did")
        if "did" in value:
            if not _is_did(did):
                raise _Broken("an entry's `did` is a DID")
            entry["did"] = did
        if "version" in value:
            version = value["version"]
            if not isinstance(version, str) or _VERSION_ID.fullmatch(version) is None:
                raise _Broken("an entry's `version` is a version ID")
            if "did" not in value:
                raise _Broken("an entry with a `version` has a `did`")
            entry["version"] = version
        if "title" in value:
            title = value["title"]
            if not isinstance(title, str) or len(title) > TITLE_LENGTH:
                raise _Broken(f"an entry's `title` is text of at most {TITLE_LENGTH} characters")
            entry["title"] = title
        if "entries" in value:
            below = _read_entries(value["entries"], depth + 1, count)
            if len(below) == 0:
                raise _Broken("an entry's `entries` is not empty")
            entry["entries"] = below
        if "did" not in value and ("title" not in entry or "entries" not in entry):
            raise _Broken("a heading, an entry without a `did`, has a `title` and entries under it")
        read.append(entry)
    return read


def read_collection_or_why(text: str) -> dict[str, Any]:
    """A collection's document from its text, with only the members these
    rules name, or ``{"problem": <the rule it breaks>}``."""
    if len(text.encode("utf-8", "surrogatepass")) > COLLECTION_LIMIT:
        return {"problem": f"a collection's document is at most {COLLECTION_LIMIT} bytes"}
    try:
        value = _parse(text)
    except _NotJson:
        return {"problem": "a collection's document is JSON"}
    if not isinstance(value, dict) or not _is_one(value.get("collection")):
        return {"problem": 'a collection\'s document is an object with `"collection": 1`'}
    if "text" in value and not isinstance(value["text"], str):
        return {"problem": "a collection's `text` is text"}
    try:
        entries = _read_entries(value.get("entries"), 1, [0])
    except _Broken as broken:
        return {"problem": str(broken)}
    read: dict[str, Any] = {"collection": 1, "entries": entries}
    if isinstance(value.get("text"), str):
        read["text"] = value["text"]
    return read


def read_feed_or_why(text: str) -> dict[str, Any]:
    """A published feed's document from its text, with only the members these
    rules name, or ``{"problem": <the rule it breaks>}``. ``includes`` is
    ignored, since a published feed expands nothing."""
    try:
        value = _parse(text)
    except _NotJson:
        return {"problem": "a feed's document is JSON"}
    if not isinstance(value, dict):
        return {"problem": "a feed's document is a JSON object"}
    if not _is_one(value.get("feed")):
        return {"problem": "`feed` is the version of the document, 1"}
    title = value.get("title")
    if not isinstance(title, str) or len(title) > TITLE_LENGTH:
        return {"problem": f"`title` is a string of at most {TITLE_LENGTH} characters"}
    for name in ("follows", "hides", "labellers"):
        entries = value.get(name)
        if not isinstance(entries, list) or not all(_is_did(each) for each in entries):
            return {"problem": f"`{name}` is a list of DIDs"}
    labels = value.get("hideLabels")
    if not isinstance(labels, list) or not all(isinstance(each, str) and each != "" for each in labels):
        return {"problem": "`hideLabels` is a list of non-empty strings"}
    return {
        "feed": 1,
        "title": title,
        "follows": value["follows"],
        "hides": value["hides"],
        "labellers": value["labellers"],
        "hideLabels": labels,
    }


# What a paper's `pdf` or `source` file is, decided from its bytes alone, as
# ``paperFileType`` in ``packages/memeplex/src/paper-file.ts`` decides it:
# a PDF begins with ``%PDF-``; a source is a gzip archive (1f 8b) or LaTeX,
# UTF-8 text with no NUL byte that does not begin as a PDF does. Both ports
# run ``tests/fixtures/memeplex-paper-file-vectors.json``.
PAPER_FILE_PROBLEM = {
    "pdf": "not a PDF",
    "source": "a source is LaTeX, or a gzip archive",
}


def paper_file_type(kind: str, data: bytes) -> str | None:
    if kind == "pdf":
        return "application/pdf" if data.startswith(b"%PDF-") else None
    if kind != "source":
        return None
    if data[:2] == b"\x1f\x8b":
        return "application/gzip"
    # A PDF may be text throughout, and is no source for being so.
    if data.startswith(b"%PDF-"):
        return None
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return None if b"\x00" in data else "application/x-tex"
