from __future__ import annotations

from dataclasses import dataclass
from importlib import metadata
import os


def _package_version() -> str:
    try:
        return metadata.version("keymaster-service")
    except metadata.PackageNotFoundError:
        return "0.17.0"


@dataclass(slots=True)
class Settings:
    bind_address: str = os.environ.get("ARCHON_BIND_ADDRESS", "0.0.0.0")
    keymaster_port: int = int(os.environ.get("ARCHON_KEYMASTER_PORT", "4226"))
    gatekeeper_api_key: str = os.environ.get("ARCHON_GATEKEEPER_API_KEY", "")
    gatekeeper_url: str = os.environ.get("ARCHON_GATEKEEPER_URL", "http://localhost:4224")
    keymaster_db: str = os.environ.get("ARCHON_KEYMASTER_DB", "json") or "json"
    # One secret under one name: the CLIs, the lightning scripts and the MCP
    # server read the same ARCHON_PASSPHRASE. ARCHON_ENCRYPTED_PASSPHRASE is
    # its older name, read second so a deployment carrying only that one
    # starts unchanged (#1020).
    passphrase: str = os.environ.get("ARCHON_PASSPHRASE") or os.environ.get("ARCHON_ENCRYPTED_PASSPHRASE", "")
    passphrase_from_old_name: bool = (
        not os.environ.get("ARCHON_PASSPHRASE") and bool(os.environ.get("ARCHON_ENCRYPTED_PASSPHRASE"))
    )
    # Both names carrying different values. One of them is not the wallet's.
    passphrase_shadowed: bool = (
        bool(os.environ.get("ARCHON_PASSPHRASE"))
        and bool(os.environ.get("ARCHON_ENCRYPTED_PASSPHRASE"))
        and os.environ.get("ARCHON_PASSPHRASE") != os.environ.get("ARCHON_ENCRYPTED_PASSPHRASE")
    )
    wallet_cache: bool = os.environ.get("ARCHON_WALLET_CACHE", "false").lower() == "true"
    default_registry: str = os.environ.get("ARCHON_DEFAULT_REGISTRY", "hyperswarm") or "hyperswarm"
    json_limit: str = os.environ.get("ARCHON_KEYMASTER_JSON_LIMIT", "4mb") or "4mb"
    upload_limit: str = os.environ.get("ARCHON_KEYMASTER_UPLOAD_LIMIT", "10mb") or "10mb"
    wallet_limit: str = os.environ.get("ARCHON_KEYMASTER_WALLET_LIMIT", "32mb") or "32mb"
    admin_api_key: str = os.environ.get("ARCHON_ADMIN_API_KEY", "")
    node_id: str = os.environ.get("ARCHON_NODE_ID", "")
    data_dir: str = os.environ.get("ARCHON_DATA_DIR", "data")
    redis_url: str = os.environ.get("ARCHON_REDIS_URL", "redis://localhost:6379") or "redis://localhost:6379"
    git_commit: str = (os.environ.get("GIT_COMMIT", "unknown") or "unknown")[:7]
    service_version: str = _package_version()


def parse_size(value: str) -> int:
    """Read a size as the TypeScript service does: digits, then b, kb or mb.

    The unit is case-insensitive and a bare number is bytes.
    """
    text = value.strip().lower()
    multiplier = 1
    for suffix, factor in (("mb", 1024 * 1024), ("kb", 1024), ("b", 1)):
        if text.endswith(suffix):
            text = text[: -len(suffix)].strip()
            multiplier = factor
            break
    if not text.isdigit():
        raise ValueError(f"invalid size: {value!r}")
    return int(text) * multiplier


def load_settings() -> Settings:
    return Settings()
