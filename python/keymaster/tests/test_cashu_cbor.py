"""The creqA CBOR decoder's limits and key names, beyond the shared vectors in
tests/fixtures/cashu-request-vectors.json, each checked against cashu-ts."""

import base64

import pytest

from keymaster.cashu_cbor import CBORError, _js_string, decode
from keymaster.cashu_crypto import CashuTokenError, decode_payment_request

MINT = "https://mint.example/cashu"


def _text(value: str) -> bytes:
    raw = value.encode()
    return (bytes([0x60 + len(raw)]) if len(raw) < 24 else bytes([0x78, len(raw)])) + raw


def _request_with_list(items: int) -> str:
    """A creqA of 10 sats from MINT with an extra field holding a list of `items` zeros."""
    cbor = (
        bytes([0xA4])
        + _text("a") + bytes([0x0A])
        + _text("u") + _text("sat")
        + _text("m") + bytes([0x81]) + _text(MINT)
        + _text("x") + bytes([0x9A]) + items.to_bytes(4, "big") + bytes(items)
    )
    return "creqA" + base64.urlsafe_b64encode(cbor).decode().rstrip("=")


def test_reads_up_to_262144_items_entries_and_chunks():
    # Four map entries and the mint, then the list's items.
    assert decode_payment_request(_request_with_list(262_139))["a"] == 10
    with pytest.raises(CashuTokenError):
        decode_payment_request(_request_with_list(262_140))


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (1, "1"),
        (-(2**64), "-18446744073709551616"),
        (1.0, "1"),
        (-0.0, "0"),
        (1.5, "1.5"),
        (0.1, "0.1"),
        (1e16, "10000000000000000"),
        (123456789012345680000.0, "123456789012345680000"),
        (1e21, "1e+21"),
        (0.000001, "0.000001"),
        (1e-7, "1e-7"),
        (1.5e-7, "1.5e-7"),
        (5e-324, "5e-324"),
        (1.7976931348623157e308, "1.7976931348623157e+308"),
        (float("nan"), "NaN"),
        (float("-inf"), "-Infinity"),
    ],
)
def test_names_a_number_key_as_javascript_does(value, text):
    assert _js_string(value) == text


def test_ignores_bytes_after_the_first_item():
    assert decode(bytes([0x01, 0xFF, 0x00])) == 1


def test_refuses_an_empty_payload():
    with pytest.raises(CBORError):
        decode(b"")
