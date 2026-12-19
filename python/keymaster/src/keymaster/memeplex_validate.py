"""Validity of the ``memeplex``, ``memeplexGrant`` and ``memeplexGrantRequest``
members of an asset's data under ``v: 1``: the published schema, then the
checks a schema cannot express.

This is packages/memeplex/src/validate.ts for the Python port, and gives the
same answer for every input. Both run tests/fixtures/memeplex-v1-vectors.json.

The schemas are the files of share/schema/memeplex/v1, which the package
carries as data (``schemas/memeplex/v1``; a test fails when the copy differs
from the published files). They are read by the small JSON Schema reader
below, which knows the keywords those files use and refuses a schema with any
other, so a schema that starts using a new keyword fails the tests instead of
being half applied. Its patterns are read as JavaScript reads them, since the
TypeScript validators compile them as JavaScript regular expressions: ``$``
matches only at the end, and ``\\s``, ``\\d``, ``\\w`` and ``.`` match what they
match in JavaScript.

This module uses the standard library alone.
"""

from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from pathlib import Path
from typing import Any

KINDS = ("post", "paper", "reply", "rating", "tag", "feed", "collection")

# The registries an object may be published on, and a grant made on.
PERMITTED_REGISTRIES = ("BTC:mainnet", "ZEC:mainnet", "ETH:mainnet", "SOL:mainnet-beta")

# The action a grant's scope has to list for a client to create an object of
# a kind.
ACTIONS = {
    "post": "memeplex:post",
    "paper": "memeplex:post",
    "reply": "memeplex:reply",
    "rating": "memeplex:rate",
    "tag": "memeplex:tag",
    "feed": "memeplex:feed",
    "collection": "memeplex:collection",
}

SCHEMA_NAMES = ("post", "paper", "reply", "rating", "tag", "feed", "collection", "grant", "grant-request")
SCHEMA_DIR = Path(__file__).resolve().parent / "schemas" / "memeplex" / "v1"


def action_for(kind: Any) -> str | None:
    """The action a grant's scope has to list for a client to create an
    object of a kind, or None for a kind these rules do not know."""
    return ACTIONS.get(kind) if isinstance(kind, str) else None


def is_permitted(registry: Any) -> bool:
    return isinstance(registry, str) and registry in PERMITTED_REGISTRIES


# JSON values ------------------------------------------------------------------


def _is_finite(value: int | float) -> bool:
    # JavaScript reads a number too large for a double as Infinity, which is
    # not a JSON number; Python keeps such an integer exactly.
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and _is_finite(value)


def _is_integer(value: Any) -> bool:
    # JSON has one number type: 1.0 is an integer, as it is in JavaScript.
    if not _is_number(value):
        return False
    return isinstance(value, int) or value.is_integer()


def _same(a: Any, b: Any) -> bool:
    """Equality of two JSON values, as a schema's const, enum and uniqueItems
    compare them: a boolean is not a number, and 1 is 1.0."""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    if _is_number(a) or _is_number(b):
        return _is_number(a) and _is_number(b) and a == b
    if isinstance(a, list) or isinstance(b, list):
        return isinstance(a, list) and isinstance(b, list) and len(a) == len(b) and all(map(_same, a, b))
    if isinstance(a, dict) or isinstance(b, dict):
        return (
            isinstance(a, dict) and isinstance(b, dict) and a.keys() == b.keys()
            and all(_same(a[key], b[key]) for key in a)
        )
    return type(a) is type(b) and a == b


def _key(value: Any) -> Any:
    """A hashable form of a JSON value, equal for two values exactly when
    _same says they are the same, so that uniqueItems takes linear time.
    Python already hashes 1 and 1.0 as one key; booleans are tagged apart
    from numbers. NaN gets a key equal to no other, because a set compares
    one object with itself by identity and Python's JSON reader returns the
    same NaN object every time."""
    if isinstance(value, bool):
        return ("boolean", value)
    if isinstance(value, (int, float)):
        if _is_finite(value):
            return ("number", value)
        if value != value:
            return ("nan", object())
        return (type(value).__name__, value)
    if isinstance(value, str):
        return ("string", value)
    if isinstance(value, list):
        return ("array", tuple(_key(item) for item in value))
    if isinstance(value, dict):
        return ("object", frozenset((name, _key(item)) for name, item in value.items()))
    if value is None:
        return ("null",)
    return ("other", object())


def _unique(items: list[Any]) -> bool:
    seen: set[Any] = set()
    for item in items:
        key = _key(item)
        if key in seen:
            return False
        seen.add(key)
    return True


# Patterns -----------------------------------------------------------------------

# What JavaScript's \s matches, as the contents of a character class.
_JS_SPACE = "\\t\\n\\x0b\\x0c\\r \\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
# The class escapes, as JavaScript reads them, inside a class and outside one.
_CLASS_ESCAPES = {"d": "0-9", "w": "A-Za-z0-9_", "s": _JS_SPACE}


def _js_pattern(pattern: str) -> re.Pattern[str]:
    """A JavaScript regular expression, as one Python reads the same way."""
    out: list[str] = []
    in_class = False
    index = 0
    while index < len(pattern):
        char = pattern[index]
        if char == "\\" and index + 1 < len(pattern):
            escaped = pattern[index + 1]
            index += 2
            lower = escaped.lower()
            if lower in _CLASS_ESCAPES:
                inner = _CLASS_ESCAPES[lower]
                if escaped.islower():
                    out.append(inner if in_class else f"[{inner}]")
                elif in_class:
                    raise ValueError(f"unsupported pattern: {pattern}")
                else:
                    out.append(f"[^{inner}]")
            else:
                out.append("\\" + escaped)
            continue
        if in_class:
            if char == "]":
                in_class = False
            out.append(char)
        elif char == "[":
            in_class = True
            out.append(char)
            # A ] first in a class is a character in Python and ends an
            # empty class in JavaScript; neither appears in the schemas.
            if pattern[index + 1:index + 2] == "]" or pattern[index + 1:index + 3] == "^]":
                raise ValueError(f"unsupported pattern: {pattern}")
        elif char == "$":
            out.append("\\Z")
        elif char == ".":
            out.append("[^\\n\\r\\u2028\\u2029]")
        else:
            out.append(char)
        index += 1
    return re.compile("".join(out))


_patterns: dict[str, re.Pattern[str]] = {}


def _matches(pattern: str, value: str) -> bool:
    compiled = _patterns.get(pattern)
    if compiled is None:
        compiled = _patterns[pattern] = _js_pattern(pattern)
    return compiled.search(value) is not None


# Schemas ------------------------------------------------------------------------

# Keywords that say nothing about validity.
_ANNOTATIONS = {"$schema", "$defs", "title", "description", "$comment"}


def _valid(schema: Any, value: Any, root: dict[str, Any]) -> bool:
    if schema is True:
        return True
    if schema is False:
        return False
    if not isinstance(schema, dict):
        raise ValueError(f"not a schema: {schema!r}")

    # uniqueItems last: by then the array's length and every item have
    # passed their own rules.
    for keyword, rule in sorted(schema.items(), key=lambda entry: entry[0] == "uniqueItems"):
        if keyword in _ANNOTATIONS:
            continue
        if not _keyword(keyword, rule, value, root):
            return False
    return True


def _keyword(keyword: str, rule: Any, value: Any, root: dict[str, Any]) -> bool:
    if keyword == "$ref":
        if not isinstance(rule, str) or not rule.startswith("#/$defs/"):
            raise ValueError(f"unsupported $ref: {rule!r}")
        return _valid(root["$defs"][rule[len("#/$defs/"):]], value, root)
    if keyword == "type":
        types = rule if isinstance(rule, list) else [rule]
        return any(_has_type(name, value) for name in types)
    if keyword == "const":
        return _same(rule, value)
    if keyword == "enum":
        return any(_same(option, value) for option in rule)
    if keyword == "allOf":
        return all(_valid(each, value, root) for each in rule)
    if keyword == "anyOf":
        return any(_valid(each, value, root) for each in rule)
    if keyword == "not":
        return not _valid(rule, value, root)

    if keyword in ("pattern", "minLength", "maxLength"):
        if not isinstance(value, str):
            return True
        if keyword == "pattern":
            return _matches(rule, value)
        # Counted in code points, as JSON Schema counts them.
        return len(value) >= rule if keyword == "minLength" else len(value) <= rule
    if keyword in ("minimum", "maximum"):
        if not _is_number(value):
            return True
        return value >= rule if keyword == "minimum" else value <= rule
    if keyword in ("items", "minItems", "maxItems", "uniqueItems"):
        if not isinstance(value, list):
            return True
        if keyword == "items":
            return all(_valid(rule, item, root) for item in value)
        if keyword == "minItems":
            return len(value) >= rule
        if keyword == "maxItems":
            return len(value) <= rule
        return not rule or _unique(value)
    if keyword in ("properties", "required", "dependentRequired"):
        if not isinstance(value, dict):
            return True
        if keyword == "properties":
            return all(_valid(rule[name], value[name], root) for name in rule if name in value)
        if keyword == "required":
            return all(name in value for name in rule)
        return all(all(other in value for other in rule[name]) for name in rule if name in value)

    raise ValueError(f"unsupported schema keyword: {keyword}")


def _has_type(name: str, value: Any) -> bool:
    if name == "object":
        return isinstance(value, dict)
    if name == "array":
        return isinstance(value, list)
    if name == "string":
        return isinstance(value, str)
    if name == "integer":
        return _is_integer(value)
    if name == "number":
        return _is_number(value)
    if name == "boolean":
        return isinstance(value, bool)
    if name == "null":
        return value is None
    raise ValueError(f"unsupported type: {name}")


@lru_cache(maxsize=None)
def schema(name: str) -> dict[str, Any]:
    """One of the published schemas, as the package carries it."""
    if name not in SCHEMA_NAMES:
        raise ValueError(f"no Memeplex schema named {name}")
    return json.loads((SCHEMA_DIR / f"{name}.json").read_text(encoding="utf-8"))


def matches_schema(name: str, value: Any) -> bool:
    root = schema(name)
    return _valid(root, value, root)


# Validity -------------------------------------------------------------------------


def _rules(data: Any) -> str | None:
    """Which rules a value asks for: None when they are these."""
    if not isinstance(data, dict):
        return "schema"
    v = data.get("v")
    if not _is_integer(v):
        return "version"
    return None if v == 1 else "unsupported"


def _is_day(year: int, month: int, day: int) -> bool:
    if month < 1 or month > 12:
        return False
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = [31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
    return 1 <= day <= days


# fullmatch, as `^...$` does in JavaScript; Python's `$` also matches before a
# final newline.
_DATE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_INSTANT = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.[0-9]+)?Z")


def _is_date(value: Any) -> bool:
    parts = _DATE.fullmatch(value) if isinstance(value, str) else None
    return bool(parts) and _is_day(*(int(part) for part in parts.groups()))


def _is_instant(value: Any) -> bool:
    parts = _INSTANT.fullmatch(value) if isinstance(value, str) else None
    if not parts:
        return False
    year, month, day, hour, minute, second = (int(part) for part in parts.groups()[:6])
    if hour > 23 or minute > 59 or second > 59:
        return False
    return _is_day(year, month, day)


def validate_object(memeplex: Any) -> str:
    """'valid', or the first thing that makes an object invalid, judged by
    the schema its own ``kind`` names. 'unsupported' is neither: the object
    states an integer ``v`` these rules do not cover."""
    other = _rules(memeplex)
    if other:
        return other

    kind = memeplex.get("kind")
    if not isinstance(kind, str) or kind not in KINDS:
        return "kind"
    if not matches_schema(kind, memeplex):
        return "schema"

    if kind == "rating" and not (
        memeplex["min"] < memeplex["max"] and memeplex["min"] <= memeplex["rating"] <= memeplex["max"]
    ):
        return "rating-bounds"
    if kind == "paper" and not any(_same(author, memeplex["author"]) for author in memeplex["authors"]):
        return "paper-authors"
    if "firstPublished" in memeplex and not _is_date(memeplex["firstPublished"]):
        return "first-published"
    if "passage" in memeplex and memeplex["passage"]["start"] >= memeplex["passage"]["end"]:
        return "passage-bounds"

    return "valid"


def _validate_scope(name: str, data: Any) -> str:
    other = _rules(data)
    if other:
        return other
    if not matches_schema(name, data):
        return "schema"
    if "expiresAt" in data and not _is_instant(data["expiresAt"]):
        return "expiry-instant"
    return "valid"


def validate_grant(memeplex_grant: Any) -> str:
    return _validate_scope("grant", memeplex_grant)


def validate_grant_request(memeplex_grant_request: Any) -> str:
    return _validate_scope("grant-request", memeplex_grant_request)
