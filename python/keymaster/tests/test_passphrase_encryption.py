"""PBKDF2 iteration counts for wallet passphrase encryption.

The vectors in tests/fixtures/passphrase-vectors.json are also run by
tests/cipher/passphrase.test.ts, so a wallet encrypted by one Keymaster
decrypts in the other.
"""

from __future__ import annotations

import hashlib
import json
import logging
from base64 import b64decode
from pathlib import Path

import pytest
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from keymaster import crypto
from keymaster.crypto import MIN_ITERATIONS, decrypt_with_passphrase, encrypt_with_passphrase

FIXTURE = json.loads(
    (Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "passphrase-vectors.json").read_text()
)


def vector(iterations: int) -> dict[str, str]:
    return next(v["blob"] for v in FIXTURE["vectors"] if v["iterations"] == iterations)


def decrypt_at(blob: dict[str, str], password: str, iterations: int) -> str:
    """Decrypts at a given count, independently of the code under test."""
    key = hashlib.pbkdf2_hmac("sha512", password.encode(), b64decode(blob["salt"]), iterations, dklen=32)
    return AESGCM(key).decrypt(b64decode(blob["iv"]), b64decode(blob["data"]), None).decode()


@pytest.fixture
def env(monkeypatch):
    def set_env(iterations: str | None, node_env: str | None) -> None:
        for name, value in (("PBKDF2_ITERATIONS", iterations), ("NODE_ENV", node_env)):
            if value is None:
                monkeypatch.delenv(name, raising=False)
            else:
                monkeypatch.setenv(name, value)

    monkeypatch.setattr(crypto, "_warned_below_minimum", False)
    return set_env


def test_uses_a_count_below_the_minimum_in_test_mode(env) -> None:
    env("1", "test")
    encrypted = encrypt_with_passphrase("fast secret", "pass")

    assert decrypt_at(encrypted, "pass", 1) == "fast secret"
    assert decrypt_with_passphrase(vector(1), FIXTURE["passphrase"]) == FIXTURE["plaintext"]


def test_encrypts_with_the_minimum_when_the_count_is_not_configured(env) -> None:
    env(None, "production")
    encrypted = encrypt_with_passphrase("default secret", "pass")

    assert decrypt_at(encrypted, "pass", MIN_ITERATIONS) == "default secret"
    assert decrypt_with_passphrase(vector(MIN_ITERATIONS), FIXTURE["passphrase"]) == FIXTURE["plaintext"]


def test_encrypts_with_the_minimum_when_the_configured_count_is_not_a_number(env) -> None:
    env("invalid", "test")
    encrypted = encrypt_with_passphrase("fallback secret", "pass")

    assert decrypt_at(encrypted, "pass", MIN_ITERATIONS) == "fallback secret"


def test_does_not_encrypt_with_fewer_than_the_minimum_outside_test_mode(env, caplog) -> None:
    env("1", None)
    with caplog.at_level(logging.WARNING, logger="keymaster.crypto"):
        encrypted = encrypt_with_passphrase("wallet secret", "pass")
        encrypt_with_passphrase("wallet secret", "pass")

    assert decrypt_at(encrypted, "pass", MIN_ITERATIONS) == "wallet secret"
    assert decrypt_with_passphrase(encrypted, "pass") == "wallet secret"
    warnings = [r for r in caplog.records if "below the minimum" in r.getMessage()]
    assert len(warnings) == 1


def test_still_decrypts_a_wallet_encrypted_with_the_configured_count_below_the_minimum(env) -> None:
    env("1", "production")

    assert decrypt_with_passphrase(vector(1), FIXTURE["passphrase"]) == FIXTURE["plaintext"]
    assert decrypt_with_passphrase(vector(MIN_ITERATIONS), FIXTURE["passphrase"]) == FIXTURE["plaintext"]
    with pytest.raises(InvalidTag):
        decrypt_with_passphrase(vector(1), "wrong")


def test_encrypts_and_decrypts_with_a_configured_count_above_the_minimum(env) -> None:
    env("150000", "production")
    encrypted = encrypt_with_passphrase("strong secret", "pass")

    assert decrypt_at(encrypted, "pass", 150000) == "strong secret"
    assert decrypt_with_passphrase(vector(150000), FIXTURE["passphrase"]) == FIXTURE["plaintext"]


def test_reads_the_count_as_parseint_does(env) -> None:
    # The TypeScript port reads the value with parseInt, which takes leading digits.
    env("150000abc", "production")

    assert crypto.encryption_iterations() == 150000


def test_treats_a_value_parseint_cannot_read_as_unset(env) -> None:
    # parseInt does not skip U+001C, which Python's \s matches.
    env("\x1c150000", "production")

    assert crypto.encryption_iterations() == MIN_ITERATIONS
