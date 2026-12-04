import json
from pathlib import Path

import pytest

from keymaster import didcomm_crypto as dc
from keymaster.crypto import b64url, generate_jwk_pair, ub64url, verify_sig

FIXTURE = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "ecdsa-signature-vectors.json").read_text()
)


@pytest.mark.parametrize("vector", FIXTURE["vectors"], ids=lambda v: v["description"])
def test_shared_ecdsa_signature_vector(vector):
    if vector["result"] == "error":
        with pytest.raises(ValueError):
            verify_sig(vector["msgHash"], vector["signature"], FIXTURE["publicJwk"])
    else:
        assert verify_sig(vector["msgHash"], vector["signature"], FIXTURE["publicJwk"]) is (vector["result"] == "valid")


ORDER = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141


def _with_signature(jws: str, signature: bytes) -> str:
    obj = json.loads(jws)
    obj["signatures"][0]["signature"] = b64url(signature)
    return json.dumps(obj)


def test_jws_with_a_high_s_or_out_of_range_signature_fails_verification():
    keys = generate_jwk_pair()
    jws = dc.sign_jws(b'{"id":"1"}', {"kid": "did:test:signer#key-1", "privateJwk": keys["privateJwk"]})
    assert dc.verify_jws(jws, keys["publicJwk"])["payload"] == b'{"id":"1"}'

    sig = ub64url(json.loads(jws)["signatures"][0]["signature"])
    r = int.from_bytes(sig[:32], "big")
    s = int.from_bytes(sig[32:], "big")
    for r2, s2 in [(r, ORDER - s), (0, s), (r, ORDER)]:
        altered = _with_signature(jws, r2.to_bytes(32, "big") + s2.to_bytes(32, "big"))
        with pytest.raises(ValueError, match="JWS signature verification failed"):
            dc.verify_jws(altered, keys["publicJwk"])
