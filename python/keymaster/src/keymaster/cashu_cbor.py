"""The CBOR decoder of a NUT-18 creqA payment request, reading what cashu-ts's
decodeCBOR reads and refusing what it refuses, so that both Keymasters take the
same requests.

It reads definite and indefinite lengths. It refuses a tag, a repeated map key,
a key that is not text or a number, a simple value below 20 or one given in two
bytes below 32, reserved additional information, a break outside an
indefinite-length item, an indefinite-length string whose chunk is not a
definite-length string of its type, text that is not UTF-8, nesting deeper
than 64, and more than 262,144 array items, map entries and string chunks in
all. Bytes after the first item are ignored.

A key that is a number is held as the text JavaScript's String gives it, so
the integer 1, the float 1.0 and the text "1" are the same key. A simple value
from 32 up is that number, and undefined is cbor2.undefined.
"""

from __future__ import annotations

import decimal
import math
import struct
from typing import Any

import cbor2

MAX_DEPTH = 64
MAX_NODES = 262_144
_INDEFINITE = 0x1F
_BREAK = 0xFF


class CBORError(ValueError):
    pass


def decode(data: bytes) -> Any:
    """The first item in `data`."""
    return _Decoder(data).item(0, 0)[0]


def _js_string(value: float) -> str:
    """The text JavaScript's String gives a number."""
    if isinstance(value, int):
        return str(value)
    if math.isnan(value):
        return "NaN"
    if math.isinf(value):
        return "Infinity" if value > 0 else "-Infinity"
    if value == 0:
        return "0"
    # repr gives the shortest digits that read back as the value, as JavaScript
    # does; they are laid out as ECMAScript's Number::toString lays them out.
    sign = "-" if value < 0 else ""
    _, digits_tuple, exponent = decimal.Decimal(repr(abs(value))).normalize().as_tuple()
    digits = "".join(map(str, digits_tuple))
    k = len(digits)
    n = k + int(exponent)
    if k <= n <= 21:
        text = digits + "0" * (n - k)
    elif 0 < n <= 21:
        text = digits[:n] + "." + digits[n:]
    elif -6 < n <= 0:
        text = "0." + "0" * -n + digits
    else:
        e = n - 1
        mantissa = digits if k == 1 else digits[0] + "." + digits[1:]
        text = f"{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"
    return sign + text


class _Decoder:
    def __init__(self, data: bytes) -> None:
        self.data = data
        self.nodes = 0

    def need(self, offset: int, count: int) -> None:
        if offset + count > len(self.data):
            raise CBORError("unexpected end of data")

    def count_node(self) -> None:
        self.nodes += 1
        if self.nodes > MAX_NODES:
            raise CBORError("too many items")

    def length(self, offset: int, info: int) -> tuple[int, int]:
        if info < 24:
            return info, offset
        if 24 <= info <= 27:
            size = 1 << (info - 24)
            self.need(offset, size)
            return int.from_bytes(self.data[offset : offset + size], "big"), offset + size
        raise CBORError("unsupported length")

    def item(self, offset: int, depth: int) -> tuple[Any, int]:
        if depth > MAX_DEPTH:
            raise CBORError("too deep")
        self.need(offset, 1)
        initial = self.data[offset]
        offset += 1
        major, info = initial >> 5, initial & 0x1F
        if major == 0:
            return self.length(offset, info)
        if major == 1:
            value, offset = self.length(offset, info)
            return -1 - value, offset
        if major in (2, 3):
            raw, offset = self.string(offset, info, major)
            return (raw if major == 2 else self.text(raw)), offset
        if major == 4:
            return self.array(offset, info, depth)
        if major == 5:
            return self.map(offset, info, depth)
        if major == 7:
            return self.simple(offset, info)
        raise CBORError("tags are not read")

    def text(self, raw: bytes) -> str:
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError as exc:
            raise CBORError("malformed UTF-8") from exc

    def is_break(self, offset: int) -> bool:
        self.need(offset, 1)
        return self.data[offset] == _BREAK

    def definite_string(self, offset: int, info: int) -> tuple[bytes, int]:
        size, offset = self.length(offset, info)
        self.need(offset, size)
        return self.data[offset : offset + size], offset + size

    def string(self, offset: int, info: int, major: int) -> tuple[bytes, int]:
        if info != _INDEFINITE:
            return self.definite_string(offset, info)
        # Each chunk of a text string is read as UTF-8 on its own.
        chunks = []
        while not self.is_break(offset):
            self.count_node()
            header = self.data[offset]
            if header >> 5 != major or header & 0x1F == _INDEFINITE:
                raise CBORError("invalid chunk")
            chunk, offset = self.definite_string(offset + 1, header & 0x1F)
            if major == 3:
                self.text(chunk)
            chunks.append(chunk)
        return b"".join(chunks), offset + 1

    def array(self, offset: int, info: int, depth: int) -> tuple[list[Any], int]:
        indefinite = info == _INDEFINITE
        size, offset = (0, offset) if indefinite else self.length(offset, info)
        items: list[Any] = []
        while indefinite or len(items) < size:
            if indefinite and self.is_break(offset):
                return items, offset + 1
            self.count_node()
            value, offset = self.item(offset, depth + 1)
            items.append(value)
        return items, offset

    def map(self, offset: int, info: int, depth: int) -> tuple[dict[str, Any], int]:
        indefinite = info == _INDEFINITE
        size, offset = (0, offset) if indefinite else self.length(offset, info)
        entries: dict[str, Any] = {}
        read = 0
        while indefinite or read < size:
            if indefinite and self.is_break(offset):
                return entries, offset + 1
            self.count_node()
            key, offset = self.item(offset, depth + 1)
            if isinstance(key, bool) or not isinstance(key, (str, int, float)):
                raise CBORError("invalid key type")
            name = key if isinstance(key, str) else _js_string(key)
            if name in entries:
                raise CBORError("duplicate map key")
            entries[name], offset = self.item(offset, depth + 1)
            read += 1
        return entries, offset

    def simple(self, offset: int, info: int) -> tuple[Any, int]:
        if info == _INDEFINITE:
            raise CBORError("unexpected break")
        if info < 24:
            if info < 20:
                raise CBORError("unknown simple value")
            return (False, True, None, cbor2.undefined)[info - 20], offset
        if info == 24:
            self.need(offset, 1)
            value = self.data[offset]
            if value < 32:
                raise CBORError("invalid simple value")
            return value, offset + 1
        if 25 <= info <= 27:
            size = 1 << (info - 24)
            self.need(offset, size)
            fmt = {2: ">e", 4: ">f", 8: ">d"}[size]
            return struct.unpack(fmt, self.data[offset : offset + size])[0], offset + size
        raise CBORError("unknown simple or float value")
