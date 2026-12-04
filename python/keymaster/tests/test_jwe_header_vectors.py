import json
from pathlib import Path

import pytest

from keymaster.crypto import parse_jwe_compact

FIXTURE = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "jwe-header-vectors.json").read_text()
)


@pytest.mark.parametrize("vector", FIXTURE["vectors"], ids=lambda v: v["description"])
def test_shared_jwe_header_vector(vector):
    if "plaintext" in vector:
        assert parse_jwe_compact(FIXTURE["privateJwk"], vector["jwe"]).decode("utf-8") == vector["plaintext"]
    elif isinstance(vector["error"], str):
        with pytest.raises(ValueError) as error:
            parse_jwe_compact(FIXTURE["privateJwk"], vector["jwe"])
        assert str(error.value) == vector["error"]
    else:
        with pytest.raises(Exception):
            parse_jwe_compact(FIXTURE["privateJwk"], vector["jwe"])
