from __future__ import annotations

import pytest

from .helpers import make_testbed


@pytest.fixture(autouse=True)
def test_mode(monkeypatch):
    # Lets PBKDF2_ITERATIONS go below the minimum, so tests encrypt wallets quickly.
    monkeypatch.setenv("NODE_ENV", "test")


@pytest.fixture
def testbed(monkeypatch):
    monkeypatch.setenv("PBKDF2_ITERATIONS", "1")
    return make_testbed()
